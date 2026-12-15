/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import {
  context,
  createContextKey,
  createNoopMeter,
  diag,
  trace,
  type Context,
  type MeterProvider,
  type TracerProvider,
} from '@opentelemetry/api';
import { hrTime, isTracingSuppressed } from '@opentelemetry/core';
import {
  GEN_AI_OPERATION_NAME_VALUE_INVOKE_WORKFLOW,
  getContentCaptureMode,
  type LocalAgentInvocation,
  type RetrievalInvocation,
  TelemetryHandler,
} from '@opentelemetry/genai-util';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
  InstrumentationNodeModuleFile,
} from '@opentelemetry/instrumentation';
import type * as Runnables from '@langchain/core/runnables';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type {
  CallbackManager,
  CallbackManagerForToolRun,
} from '@langchain/core/callbacks/manager';
import type { StructuredTool } from '@langchain/core/tools';
import type { VectorStoreRetriever } from '@langchain/core/vectorstores';
import type { MemoryVectorStore } from '@langchain/classic/vectorstores/memory';
import type * as PregelModule from '@langchain/langgraph/pregel';
/** @knipignore */
import { PACKAGE_NAME, PACKAGE_VERSION } from './version';
import { LangChainInstrumentationConfig } from './types';
import {
  isRecord,
  parseBatchOutputMessages,
  parseInputMessages,
  parseOutputMessages,
  snapshotInputMessages,
} from './content';
import { addToolCallbacks, getToolContext } from './tool-callbacks';
import { addGraphCallbacks, getGraphContext } from './graph-callbacks';
import {
  trackAgentComposition,
  trackReactAgentFactory,
} from './internal-react-agent';
import {
  getAgentGraph,
  isInternalWorkflow,
  isTrackingFactory,
  markAgentGraph,
  markAgentPrompt,
  markStructuredOutput,
  markWorkflow,
  ownValue,
  trackFactory,
  trackOwnedWorkflow,
} from './internal-workflows';

const MODULE_NAME = '@langchain/core';
const SUPPORTED_VERSIONS = ['>=1.0.0 <2'];
const ACTIVE_GRAPH_CONTEXT = createContextKey(
  'opentelemetry.langchain.active_graph_context'
);

interface WorkflowPatch {
  owners: Set<LangChainInstrumentation>;
  restore: () => void;
}

function hasEnabledOwner(
  owners: Set<LangChainInstrumentation>,
  restore: () => void
): boolean {
  for (const owner of owners) {
    if (owner.isEnabled()) return true;
  }
  restore();
  return false;
}

const workflowPatches = new WeakMap<object, Map<PropertyKey, WorkflowPatch>>();
const graphConfigurations = new WeakMap<object, (config: unknown) => void>();
interface AgentCall {
  graph: object;
  input: unknown;
  options: object;
  resolved?: object;
}

const agentCalls = new AsyncLocalStorage<{
  preparing?: AgentCall;
  delegated?: AgentCall;
}>();

interface AgentModule {
  ReactAgent: {
    prototype: Pick<
      ReturnType<typeof import('langchain').createAgent>,
      'invoke'
    > & {
      withConfig: (...args: never[]) => unknown;
    };
  };
}

interface ToolExecutor {
  _call(
    input: unknown,
    runManager?: CallbackManagerForToolRun,
    config?: Runnables.RunnableConfig
  ): unknown;
}

function isToolExecutor(target: object): target is ToolExecutor {
  return '_call' in target && typeof target._call === 'function';
}

interface WorkflowState {
  invocation: LocalAgentInvocation;
  batch: boolean;
  ending: boolean;
}

/**
 * Tracks all loaded CJS/ESM module copies, including those loaded while
 * disabled, so each copy is patched or unpatched together.
 */
function createTrackedModuleFile<T extends object>(
  name: string,
  patch: (module: T) => void,
  unpatch: (module: T) => void,
  track?: (module: T) => void
): InstrumentationNodeModuleFile {
  const instances = new Set<T>();
  const file = new InstrumentationNodeModuleFile(
    name,
    SUPPORTED_VERSIONS,
    (module: T) => {
      instances.add(module);
      for (const instance of instances) {
        track?.(instance);
        patch(instance);
      }
      return module;
    },
    () => {
      for (const instance of instances) unpatch(instance);
    }
  );
  let exports: T | undefined;
  Object.defineProperty(file, 'moduleExports', {
    get: () => exports,
    set: (module: T) => {
      exports = module;
      instances.add(module);
      // Factory identity hooks stay active while disabled, without telemetry.
      // Otherwise adapters created during disable cannot be identified later.
      track?.(module);
    },
  });
  return file;
}

export class LangChainInstrumentation extends InstrumentationBase<LangChainInstrumentationConfig> {
  declare private _telemetry: TelemetryHandler | undefined;
  declare private _telemetryTracerProvider: TracerProvider | undefined;
  declare private _telemetryMeterProvider: MeterProvider | undefined;
  declare private _toolExecutors: Set<WeakRef<ToolExecutor>> | undefined;
  declare private _callbackManager: typeof CallbackManager | undefined;
  declare private _memoryStorePrototypes: WeakSet<object> | undefined;
  declare private _getGraphConfig:
    | (typeof import('@langchain/langgraph'))['getConfig']
    | undefined;

  constructor(config: LangChainInstrumentationConfig = {}) {
    super(PACKAGE_NAME, PACKAGE_VERSION, config);
  }

  override setConfig(config: LangChainInstrumentationConfig = {}) {
    super.setConfig(config);
    this._telemetry = undefined;
  }

  override setTracerProvider(provider: TracerProvider) {
    super.setTracerProvider(provider);
    this._telemetryTracerProvider = provider;
    this._telemetry = undefined;
  }

  override setMeterProvider(provider: MeterProvider) {
    super.setMeterProvider(provider);
    this._telemetryMeterProvider = provider;
    this._telemetry = undefined;
  }

  override disable() {
    super.disable();
    for (const reference of this._toolExecutors ?? []) {
      const target = reference.deref();
      if (target) this._unpatchMethod(target, '_call');
    }
    this._toolExecutors?.clear();
  }

  private _getTelemetry(): TelemetryHandler {
    return (this._telemetry ??= this._createTelemetry(
      this._telemetryMeterProvider
    ));
  }

  private _createTelemetry(meterProvider?: MeterProvider): TelemetryHandler {
    return new TelemetryHandler({
      instrumentationName: PACKAGE_NAME,
      instrumentationVersion: PACKAGE_VERSION,
      tracerProvider: this._telemetryTracerProvider,
      meterProvider,
      diag: this._diag,
      config: this.getConfig(),
    });
  }

  protected init() {
    const files = ['cjs', 'js'].flatMap(extension => [
      createTrackedModuleFile(
        `${MODULE_NAME}/dist/runnables/base.${extension}`,
        (module: typeof Runnables) => this._patchRunnables(module),
        (module: typeof Runnables) => this._unpatchRunnables(module),
        (module: typeof Runnables) => this._trackRunnableFactories(module)
      ),
      createTrackedModuleFile(
        `${MODULE_NAME}/dist/runnables/config.${extension}`,
        () => {},
        () => {},
        (module: Pick<typeof Runnables, 'mergeConfigs'>) => {
          // The CJS runnables entry point copies this export at load time.
          if (!isTrackingFactory(module.mergeConfigs))
            this._wrapTracking(
              module,
              'mergeConfigs',
              trackFactory((result, _receiver, args) => {
                const call = agentCalls.getStore()?.preparing;
                if (call && args[1] === call.options && isRecord(result))
                  call.resolved = result;
              }, this._diag)
            );
        }
      ),
      createTrackedModuleFile(
        `${MODULE_NAME}/dist/runnables/history.${extension}`,
        () => {},
        () => {},
        (module: Pick<typeof Runnables, 'RunnableWithMessageHistory'>) =>
          this._trackWorkflowOwner(module.RunnableWithMessageHistory)
      ),
      createTrackedModuleFile(
        `${MODULE_NAME}/dist/runnables/passthrough.${extension}`,
        () => {},
        () => {},
        (module: typeof Runnables) => {
          if (!isTrackingFactory(module.RunnablePassthrough.assign))
            this._wrapTracking(
              module.RunnablePassthrough,
              'assign',
              trackFactory(
                result => markWorkflow(ownValue(result, 'mapper')),
                this._diag
              )
            );
        }
      ),
      createTrackedModuleFile(
        `${MODULE_NAME}/dist/language_models/chat_models.${extension}`,
        () => {},
        () => {},
        (module: { BaseChatModel: typeof BaseChatModel }) => {
          if (
            !isTrackingFactory(
              module.BaseChatModel.prototype.withStructuredOutput
            )
          )
            this._wrapTracking(
              module.BaseChatModel.prototype,
              'withStructuredOutput',
              trackFactory(
                (result, _receiver, args) =>
                  markStructuredOutput(result, ownValue(args[1], 'includeRaw')),
                this._diag
              )
            );
        }
      ),
      createTrackedModuleFile(
        `${MODULE_NAME}/dist/language_models/structured_output.${extension}`,
        () => {},
        () => {},
        (module: {
          assembleStructuredOutputPipeline: (
            llm: unknown,
            parser: unknown,
            includeRaw?: boolean,
            runName?: string
          ) => unknown;
        }) => {
          if (!isTrackingFactory(module.assembleStructuredOutputPipeline))
            this._wrapTracking(
              module,
              'assembleStructuredOutputPipeline',
              trackFactory(
                (result, _receiver, args) =>
                  markStructuredOutput(result, args[2]),
                this._diag
              )
            );
        }
      ),
      createTrackedModuleFile(
        `${MODULE_NAME}/dist/tools/index.${extension}`,
        (module: { StructuredTool: typeof StructuredTool }) =>
          this._patchToolCalls(module.StructuredTool),
        (module: { StructuredTool: typeof StructuredTool }) =>
          this._unpatchMethod(module.StructuredTool.prototype, 'call')
      ),
      createTrackedModuleFile(
        `${MODULE_NAME}/dist/callbacks/manager.${extension}`,
        (module: { CallbackManager: typeof CallbackManager }) =>
          this._patchToolCallbacks(module.CallbackManager),
        (module: { CallbackManager: typeof CallbackManager }) =>
          this._unpatchMethod(
            module.CallbackManager.prototype,
            'handleToolStart'
          ),
        (module: { CallbackManager: typeof CallbackManager }) => {
          this._callbackManager = module.CallbackManager;
        }
      ),
      createTrackedModuleFile(
        `${MODULE_NAME}/dist/vectorstores.${extension}`,
        (module: { VectorStoreRetriever: typeof VectorStoreRetriever }) =>
          this._patchRetriever(module.VectorStoreRetriever),
        (module: { VectorStoreRetriever: typeof VectorStoreRetriever }) =>
          this._unpatchMethod(module.VectorStoreRetriever.prototype, 'invoke')
      ),
    ]);
    return [
      new InstrumentationNodeModuleDefinition(
        MODULE_NAME,
        SUPPORTED_VERSIONS,
        undefined,
        undefined,
        files
      ),
      new InstrumentationNodeModuleDefinition(
        '@langchain/classic',
        SUPPORTED_VERSIONS,
        undefined,
        undefined,
        ['cjs', 'js'].map(extension =>
          createTrackedModuleFile(
            `@langchain/classic/dist/vectorstores/memory.${extension}`,
            (module: { MemoryVectorStore: typeof MemoryVectorStore }) =>
              (this._memoryStorePrototypes ??= new WeakSet()).add(
                module.MemoryVectorStore.prototype
              ),
            (module: { MemoryVectorStore: typeof MemoryVectorStore }) =>
              this._memoryStorePrototypes?.delete(
                module.MemoryVectorStore.prototype
              )
          )
        )
      ),
      new InstrumentationNodeModuleDefinition(
        'langchain',
        SUPPORTED_VERSIONS,
        undefined,
        undefined,
        ['cjs', 'js'].flatMap(extension => [
          createTrackedModuleFile(
            `langchain/dist/agents/index.${extension}`,
            () => {},
            () => {},
            (module: { createAgent: (...args: never[]) => unknown }) => {
              if (!isTrackingFactory(module.createAgent))
                this._wrapTracking(
                  module,
                  'createAgent',
                  trackFactory(markAgentGraph, this._diag)
                );
            }
          ),
          createTrackedModuleFile(
            `langchain/dist/agents/ReactAgent.${extension}`,
            (module: AgentModule) => {
              this._patchMethod(
                module.ReactAgent.prototype,
                'invoke',
                (owners, restore) => original =>
                  function (this: object, ...args) {
                    if (!hasEnabledOwner(owners, restore))
                      return original.apply(this, args);
                    const graph = getAgentGraph(this);
                    if (!graph || isTracingSuppressed(context.active()))
                      return original.apply(this, args);
                    // Older agents forward the config, newer ones merge it with
                    // defaults first. Give this call its own observable identity.
                    if (args[1] != null && !isRecord(args[1]))
                      return original.apply(this, args);
                    const options =
                      args[1] == null
                        ? {}
                        : new Proxy(args[1], {
                            get: (target, key) =>
                              Reflect.get(target, key, target),
                          });
                    args[1] = options;
                    return agentCalls.run(
                      { preparing: { graph, input: args[0], options } },
                      () => original.apply(this, args)
                    );
                  }
              );
            },
            module =>
              this._unpatchMethod(module.ReactAgent.prototype, 'invoke'),
            module => {
              if (
                typeof module.ReactAgent.prototype.withConfig === 'function' &&
                !isTrackingFactory(module.ReactAgent.prototype.withConfig)
              )
                this._wrapTracking(
                  module.ReactAgent.prototype,
                  'withConfig',
                  trackFactory(markAgentGraph, this._diag)
                );
            }
          ),
          createTrackedModuleFile(
            `langchain/dist/agents/withAgentName.${extension}`,
            () => {},
            () => {},
            (module: {
              withAgentName: (model: unknown, mode: unknown) => unknown;
            }) => {
              if (!isTrackingFactory(module.withAgentName))
                this._wrapTracking(
                  module,
                  'withAgentName',
                  trackFactory(result => markWorkflow(result), this._diag)
                );
            }
          ),
          createTrackedModuleFile(
            `langchain/dist/agents/utils.${extension}`,
            () => {},
            () => {},
            (module: { getPromptRunnable: (prompt: unknown) => unknown }) => {
              if (
                typeof module.getPromptRunnable === 'function' &&
                !isTrackingFactory(module.getPromptRunnable)
              ) {
                this._wrapTracking(
                  module,
                  'getPromptRunnable',
                  trackFactory(result => markAgentPrompt(result), this._diag)
                );
              }
            }
          ),
        ])
      ),
      new InstrumentationNodeModuleDefinition(
        '@langchain/langgraph',
        SUPPORTED_VERSIONS,
        undefined,
        undefined,
        ['cjs', 'js'].flatMap(extension => [
          createTrackedModuleFile(
            `@langchain/langgraph/dist/pregel/utils/config.${extension}`,
            () => {},
            () => {},
            (
              module: Pick<
                typeof import('@langchain/langgraph'),
                'getConfig'
              > & {
                ensureLangGraphConfig: (...args: never[]) => unknown;
              }
            ) => {
              this._getGraphConfig = module.getConfig;
              if (
                typeof module.ensureLangGraphConfig === 'function' &&
                !isTrackingFactory(module.ensureLangGraphConfig)
              )
                this._wrapTracking(
                  module,
                  'ensureLangGraphConfig',
                  trackFactory((result, _receiver, args) => {
                    if (!isRecord(args[1])) return;
                    const configure = graphConfigurations.get(args[1]);
                    graphConfigurations.delete(args[1]);
                    try {
                      configure?.(result);
                    } catch {
                      this._diag.warn(
                        'LangChain: could not register graph callbacks'
                      );
                    }
                  }, this._diag)
                );
            }
          ),
          createTrackedModuleFile(
            `@langchain/langgraph/dist/pregel/index.${extension}`,
            (module: typeof PregelModule) => this._patchGraphs(module),
            (module: typeof PregelModule) => {
              this._unpatchMethod(module.Pregel.prototype, '_streamIterator');
              this._unpatchMethod(module.Pregel.prototype, 'invoke');
              this._unpatchMethod(module.Pregel.prototype, 'getState');
            },
            (module: typeof PregelModule) => {
              if (!isTrackingFactory(module.Pregel.prototype.withConfig))
                this._wrapTracking(
                  module.Pregel.prototype,
                  'withConfig',
                  trackFactory((result, receiver) => {
                    if (isRecord(receiver) && isInternalWorkflow(receiver))
                      markWorkflow(result);
                  }, this._diag)
                );
            }
          ),
          createTrackedModuleFile(
            `@langchain/langgraph/dist/utils.${extension}`,
            (module: {
              RunnableCallable: {
                prototype: Pick<Runnables.Runnable, 'invoke'>;
              };
            }) => {
              this._patchMethod(
                module.RunnableCallable.prototype,
                'invoke',
                (owners, restore) => original =>
                  new Proxy(original, {
                    apply: (
                      target,
                      receiver: Runnables.Runnable,
                      args: Parameters<typeof original>
                    ) => {
                      const owner = Array.from(owners)
                        .reverse()
                        .find(instance => instance.isEnabled());
                      if (!owner) restore();
                      const invoke = () =>
                        Reflect.apply(target, receiver, args);
                      return owner
                        ? owner._withGraphContext(args[1], invoke)
                        : invoke();
                    },
                  })
              );
            },
            (module: {
              RunnableCallable: {
                prototype: Pick<Runnables.Runnable, 'invoke'>;
              };
            }) =>
              this._unpatchMethod(module.RunnableCallable.prototype, 'invoke')
          ),
          createTrackedModuleFile(
            `@langchain/langgraph/dist/prebuilt/agentName.${extension}`,
            () => {},
            () => {},
            (module: {
              withAgentName: (model: unknown, mode: unknown) => unknown;
            }) => {
              if (!isTrackingFactory(module.withAgentName))
                this._wrapTracking(
                  module,
                  'withAgentName',
                  trackFactory(markWorkflow, this._diag)
                );
            }
          ),
          createTrackedModuleFile(
            `@langchain/langgraph/dist/prebuilt/react_agent_executor.${extension}`,
            () => {},
            () => {},
            (module: { createReactAgent: (...args: never[]) => unknown }) => {
              if (!isTrackingFactory(module.createReactAgent))
                this._wrapTracking(
                  module,
                  'createReactAgent',
                  trackReactAgentFactory(this._diag)
                );
            }
          ),
        ])
      ),
    ];
  }

  private _withGraphContext<R>(options: unknown, invoke: () => R): R {
    const parent = context.active();
    if (isTracingSuppressed(parent)) return invoke();
    let graph: Context | undefined;
    try {
      graph = getGraphContext(ownValue(options, 'callbacks'));
    } catch {
      this._diag.warn('LangChain: could not read graph execution context');
    }
    // Descendant spans inherit this invocation marker; preserve their context.
    return graph && parent.getValue(ACTIVE_GRAPH_CONTEXT) !== graph
      ? context.with(graph.setValue(ACTIVE_GRAPH_CONTEXT, graph), invoke)
      : invoke();
  }

  private _patchRetriever(cls: typeof VectorStoreRetriever) {
    const inheritsInvoke = !Object.hasOwn(cls.prototype, 'invoke');
    this._patchMethod(
      cls.prototype,
      'invoke',
      (owners, restore) => original =>
        function (this: VectorStoreRetriever, ...args) {
          const owner = Array.from(owners)
            .reverse()
            .find(instance => instance.isEnabled());
          if (!owner) restore();
          const invoke = () => {
            // BaseRetriever.invoke can be wrapped or unwrapped after we enable.
            const method: typeof original = inheritsInvoke
              ? Reflect.get(
                  Object.getPrototypeOf(cls.prototype),
                  'invoke',
                  this
                )
              : original;
            return method.apply(this, args);
          };
          return owner
            ? owner._traceRetrieval(this, args[0], invoke)
            : invoke();
        }
    );
  }

  private _traceRetrieval(
    retriever: VectorStoreRetriever,
    query: string,
    invoke: () => ReturnType<VectorStoreRetriever['invoke']>
  ): ReturnType<VectorStoreRetriever['invoke']> {
    const parent = context.active();
    if (!this._memoryStorePrototypes || isTracingSuppressed(parent))
      return invoke();
    let invocation: RetrievalInvocation | undefined;
    try {
      // Only the concrete in-memory implementation is owned by LangChain.
      // Never use a provider's methods or reported type name to identify it.
      const store = ownValue(retriever, 'vectorStore');
      if (
        isRecord(store) &&
        this._memoryStorePrototypes.has(Object.getPrototypeOf(store))
      ) {
        invocation = this._getTelemetry().startRetrieval({
          queryText: query,
          topK: retriever.k,
          parentContext: parent,
        });
      }
    } catch {
      this._diag.warn('LangChain: could not start retrieval telemetry');
    }
    if (!invocation) return invoke();
    const active = invocation;
    const fail = (error: unknown) =>
      active.fail({ errorType: this._errorType(error) });
    let result: ReturnType<VectorStoreRetriever['invoke']>;
    try {
      result = active.withContext(invoke);
    } catch (error) {
      fail(error);
      throw error;
    }
    try {
      void result.then(documents => {
        try {
          active.setDocuments(documents);
        } catch {
          this._diag.warn('LangChain: could not extract retrieval documents');
        } finally {
          active.stop();
        }
      }, fail);
    } catch {
      this._diag.warn('LangChain: could not observe retrieval result');
      active.stop();
    }
    return result;
  }

  private _patchGraphs(module: typeof PregelModule) {
    const prototype = module.Pregel.prototype;
    this._patchMethod(
      prototype,
      'getState',
      (owners, restore) => original =>
        new Proxy(original, {
          apply(target, receiver, args) {
            const invoke = () => Reflect.apply(target, receiver, args);
            if (!hasEnabledOwner(owners, restore)) return invoke();
            // Checkpointers receive the agent's resolved config and can reuse
            // even that exact object for an independent graph call.
            return agentCalls.getStore()?.preparing
              ? agentCalls.exit(invoke)
              : invoke();
          },
        })
    );
    this._patchMethod(
      prototype,
      'invoke',
      (owners, restore) => original =>
        new Proxy(original, {
          apply(target, receiver, args) {
            const invoke = () => Reflect.apply(target, receiver, args);
            if (!hasEnabledOwner(owners, restore)) return invoke();
            const scope = agentCalls.getStore();
            const call = scope?.preparing;
            if (
              call &&
              receiver === call.graph &&
              args[1] &&
              (args[1] === call.options || args[1] === call.resolved)
            ) {
              return agentCalls.run({ delegated: call }, invoke);
            }
            return scope ? agentCalls.exit(invoke) : invoke();
          },
        })
    );
    // Observe the SDK's resolved configuration instead of duplicating its
    // version-dependent merging of callbacks, metadata and configurable.
    this._patchMethod(
      module.Pregel.prototype,
      '_streamIterator',
      (owners, restore) => original =>
        new Proxy(original, {
          apply(
            target,
            receiver: Runnables.Runnable,
            args: [unknown, Runnables.RunnableConfig?]
          ) {
            const owner = Array.from(owners)
              .reverse()
              .find(instance => instance.isEnabled());
            if (!owner) restore();
            const active = context.active();
            const entry = agentCalls.getStore();
            const agent =
              entry?.delegated?.graph === receiver
                ? entry.delegated
                : undefined;
            if (
              !owner ||
              isTracingSuppressed(active) ||
              (isInternalWorkflow(receiver) && !agent)
            )
              return Reflect.apply(target, receiver, args);
            if (agent && entry) entry.delegated = undefined;
            const manager = owner._callbackManager;
            if (!manager) {
              owner._diag.warn(
                'LangChain: graph callback manager is unavailable'
              );
              return Reflect.apply(target, receiver, args);
            }
            let end:
              | ((output: unknown, failure?: { error: unknown }) => void)
              | undefined;
            try {
              const inherited = owner._getGraphConfig?.();
              const inheritedParent = getGraphContext(
                ownValue(inherited, 'callbacks')
              );
              // Each iterator needs its own identity even when options are reused.
              const options: Runnables.RunnableConfig = Object.create(
                Object.getPrototypeOf(args[1] ?? {}),
                Object.getOwnPropertyDescriptors(args[1] ?? {})
              );
              graphConfigurations.set(options, config => {
                if (!owner.isEnabled()) return;
                if (!isRecord(config))
                  throw new TypeError(
                    'Unsupported normalized graph configuration'
                  );
                const callbacks = ownValue(config, 'callbacks');
                function isManager(value: unknown): value is CallbackManager {
                  return (
                    isRecord(value) &&
                    typeof value.copy === 'function' &&
                    Array.isArray(value.handlers)
                  );
                }
                if (
                  callbacks !== undefined &&
                  !Array.isArray(callbacks) &&
                  !isManager(callbacks)
                )
                  throw new TypeError(
                    'Unsupported graph callback configuration'
                  );
                const runName = ownValue(config, 'runName');
                const configurable = ownValue(config, 'configurable');
                const configured = manager._configureSync(callbacks ?? []);
                if (!configured) return;
                const generatedMessages =
                  agent &&
                  getContentCaptureMode(
                    owner.getConfig().captureContent,
                    owner._diag
                  ) === 'span_only'
                    ? new WeakSet<object>()
                    : undefined;
                const graphCallbacks = addGraphCallbacks(
                  configured,
                  manager,
                  (input, metadata, parent) => {
                    if (
                      !owner.isEnabled() ||
                      isTracingSuppressed(context.active())
                    )
                      return undefined;
                    try {
                      const parentContext = trace.getSpan(active)
                        ? active
                        : (parent ?? inheritedParent ?? active);
                      const runConfig = { runName, configurable, metadata };
                      if (agent) {
                        const run = owner._startAgent(
                          receiver,
                          agent.input,
                          runConfig,
                          parentContext,
                          generatedMessages
                        );
                        end = run.end;
                        return run.context;
                      }
                      const state = owner._startWorkflow(
                        receiver,
                        input,
                        runConfig,
                        false,
                        parentContext
                      );
                      end = (output, failure) =>
                        owner._end(state, output, failure);
                      return state.invocation.getContext();
                    } catch {
                      owner._diag.warn(
                        'LangChain: could not start graph telemetry'
                      );
                      return undefined;
                    }
                  },
                  (output, failure) => end?.(output, failure),
                  owner._diag,
                  generatedMessages
                );
                config.callbacks = graphCallbacks;
              });
              args[1] = options;
            } catch {
              owner._diag.warn('LangChain: could not register graph callbacks');
            }
            return Reflect.apply(target, receiver, args);
          },
        })
    );
  }

  private _patchToolCalls(tool: typeof StructuredTool) {
    this._patchMethod(
      tool.prototype,
      'call',
      (owners, restore) => original =>
        function (this: StructuredTool, ...args: Parameters<typeof original>) {
          const owner = Array.from(owners)
            .reverse()
            .find(instance => instance.isEnabled());
          if (!owner) restore();
          try {
            owner?._patchToolExecution(this);
          } catch {
            owner?._diag.warn('LangChain: could not patch tool execution');
          }
          try {
            if (owner && !isTracingSuppressed(context.active())) {
              const config = args[1];
              // Match the SDK's config/callback overload without modifying it.
              if (
                !config ||
                (!Array.isArray(config) &&
                  !('name' in config) &&
                  config.callbacks === undefined)
              ) {
                args[1] = { ...config, callbacks: [] };
              }
            }
          } catch {
            owner?._diag.warn('LangChain: could not configure tool callbacks');
          }
          return original.apply(this, args);
        }
    );
  }

  private _patchToolExecution(target: object) {
    // _call is implemented by concrete subclasses, including user-defined tools.
    while (!Object.prototype.hasOwnProperty.call(target, '_call')) {
      const prototype: object | null = Object.getPrototypeOf(target);
      if (!prototype) {
        this._diag.warn('LangChain: could not find tool execution method');
        return;
      }
      target = prototype;
    }
    if (!isToolExecutor(target)) {
      this._diag.warn('LangChain: tool execution method is not callable');
      return;
    }
    if (workflowPatches.get(target)?.get('_call')?.owners.has(this)) return;
    this._patchMethod(
      target,
      '_call',
      (owners, restore) => original =>
        function (this: ToolExecutor, ...args: Parameters<typeof original>) {
          const owner = Array.from(owners)
            .reverse()
            .find(instance => instance.isEnabled());
          if (!owner) restore();
          let toolContext: Context | undefined;
          try {
            if (owner && !isTracingSuppressed(context.active()))
              toolContext = getToolContext(args[1]);
          } catch {
            owner?._diag.warn(
              'LangChain: could not read tool execution context'
            );
          }
          return toolContext
            ? context.with(toolContext, original, this, ...args)
            : original.apply(this, args);
        }
    );
    const targets = (this._toolExecutors ??= new Set());
    for (const reference of targets) {
      if (!reference.deref()) targets.delete(reference);
    }
    targets.add(new WeakRef(target));
  }

  private _patchToolCallbacks(manager: typeof CallbackManager) {
    this._patchMethod(
      manager.prototype,
      'handleToolStart',
      (owners, restore) => {
        const currentOwner = () =>
          Array.from(owners)
            .reverse()
            .find(instance => instance.isEnabled());
        return original =>
          function (
            this: CallbackManager,
            ...args: Parameters<typeof original>
          ) {
            const owner = currentOwner();
            if (!owner) {
              restore();
              return original.apply(this, args);
            }
            let invocation = this;
            try {
              // The SDK run manager retains this invocation's handler, even
              // when the caller reuses its callback manager or run ID.
              invocation = addToolCallbacks(
                this.copy(),
                manager,
                () => currentOwner()?._getTelemetry(),
                () => currentOwner()?._diag ?? diag,
                () =>
                  trace.getSpan(context.active())
                    ? undefined
                    : getGraphContext(this)
              );
            } catch {
              owner._diag.warn('LangChain: could not register tool callbacks');
            }
            return original.apply(invocation, args);
          };
      }
    );
  }

  private _trackRunnableFactories(module: typeof Runnables) {
    if (!module.Runnable) return;
    for (const owner of [module.Runnable, module.RunnableSequence]) {
      if (
        typeof owner.prototype.pipe === 'function' &&
        !isTrackingFactory(owner.prototype.pipe)
      )
        this._wrapTracking(
          owner.prototype,
          'pipe',
          trackAgentComposition(this._diag)
        );
    }
    this._trackWorkflowOwner(module.RunnableToolLike);
    if (!isTrackingFactory(module.Runnable.prototype.asTool))
      this._wrapTracking(
        module.Runnable.prototype,
        'asTool',
        trackFactory(
          result => markWorkflow(ownValue(result, 'bound')),
          this._diag
        )
      );
    if (!isTrackingFactory(module.Runnable.prototype.assign))
      this._wrapTracking(
        module.Runnable.prototype,
        'assign',
        trackFactory(
          result => markWorkflow(ownValue(ownValue(result, 'last'), 'mapper')),
          this._diag
        )
      );
    if (!isTrackingFactory(module.RunnableBinding.prototype.withConfig))
      this._wrapTracking(
        module.RunnableBinding.prototype,
        'withConfig',
        trackFactory((result, receiver) => {
          if (receiver instanceof module.RunnableToolLike) {
            // ToolLike.withConfig constructs a new adapter around the old one.
            markWorkflow(ownValue(receiver, 'bound'));
            markWorkflow(ownValue(result, 'bound'));
          }
        }, this._diag)
      );
  }

  private _trackWorkflowOwner(
    owner: (abstract new (...args: never[]) => object) & {
      prototype: Pick<Runnables.Runnable<unknown, unknown>, 'invoke' | 'batch'>;
    }
  ) {
    for (const method of ['invoke', 'batch'] as const) {
      if (!isTrackingFactory(owner.prototype[method])) {
        this._wrapTracking(
          owner.prototype,
          method,
          trackOwnedWorkflow(owner, this._diag)
        );
      }
    }
  }

  private _wrapTracking<T extends object, K extends keyof T>(
    target: T,
    method: K,
    factory: (original: T[K]) => T[K]
  ) {
    // Tracking stays active while disabled, so never unwrap another owner.
    // defineProperty also supports import-in-the-middle module proxies.
    Object.defineProperty(target, method, {
      configurable: true,
      writable: true,
      value: factory(target[method]),
    });
  }

  /**
   * Wraps sequence and map invocations, plus the sequence-specific batch path.
   */
  private _patchRunnables(module: typeof Runnables) {
    for (const cls of [module.RunnableSequence, module.RunnableMap]) {
      this._patchMethod(cls.prototype, 'invoke', (owners, restore) =>
        this._createInvokeWrapper(owners, restore)
      );
    }
    // Sequence has an optimized batch; Map's inherited batch invokes
    // each item separately and is already covered by its invoke patch.
    this._patchMethod(
      module.RunnableSequence.prototype,
      'batch',
      (owners, restore) => this._createBatchWrapper(owners, restore)
    );
  }

  private _patchMethod<T extends object, K extends keyof T>(
    target: T,
    method: K,
    factory: (
      owners: Set<LangChainInstrumentation>,
      restore: () => void
    ) => (original: T[K]) => T[K]
  ) {
    const patches =
      workflowPatches.get(target) ?? new Map<PropertyKey, WorkflowPatch>();
    workflowPatches.set(target, patches);
    const existing = patches.get(method);
    if (existing) {
      existing.owners.add(this);
      return;
    }
    const owners = new Set([this]);
    const original = target[method];
    const inherited = !Object.hasOwn(target, method);
    const patch: WorkflowPatch = {
      owners,
      restore: () => {
        if (owners.size !== 0 || target[method] !== wrapped) return;
        if (inherited) Reflect.deleteProperty(target, method);
        else target[method] = original;
        if (patches.get(method) === patch) patches.delete(method);
      },
    };
    const wrapped = factory(owners, patch.restore)(original);
    // The base _wrap removes existing wrappers, including those we do not own.
    target[method] = wrapped;
    patches.set(method, patch);
  }

  /**
   * Restores the runnable methods wrapped by this instrumentation.
   */
  private _unpatchRunnables(module: typeof Runnables) {
    for (const cls of [module.RunnableSequence, module.RunnableMap]) {
      this._unpatchMethod(cls.prototype, 'invoke');
    }
    this._unpatchMethod(module.RunnableSequence.prototype, 'batch');
  }

  private _unpatchMethod(
    target: object,
    method:
      | 'invoke'
      | 'batch'
      | 'call'
      | '_call'
      | 'handleToolStart'
      | '_streamIterator'
      | 'getState'
  ) {
    const patches = workflowPatches.get(target);
    if (!patches) return;
    const patch = patches.get(method);
    if (!patch?.owners.delete(this)) return;
    patch.restore();
  }

  private _createInvokeWrapper(
    owners: Set<LangChainInstrumentation>,
    restore: () => void
  ) {
    return <T extends Runnables.Runnable, R>(
      original: (this: T, ...args: Parameters<T['invoke']>) => R
    ) =>
      function (this: T, ...args: Parameters<T['invoke']>): R {
        const owner = Array.from(owners)
          .reverse()
          .find(instance => instance.isEnabled());
        const invoke = () => original.apply(this, args);
        // An outer wrapper may have exposed us again after the last disable.
        if (!owner) restore();
        return owner
          ? owner._traceWorkflow(this, args[0], args[1], false, invoke)
          : invoke();
      };
  }

  private _createBatchWrapper(
    owners: Set<LangChainInstrumentation>,
    restore: () => void
  ) {
    return <T extends Runnables.RunnableSequence, R>(
      original: (this: T, ...args: Parameters<T['batch']>) => R
    ) =>
      function (this: T, ...args: Parameters<T['batch']>): R {
        const owner = Array.from(owners)
          .reverse()
          .find(instance => instance.isEnabled());
        const invoke = () => original.apply(this, args);
        if (!owner) restore();
        return owner
          ? owner._traceWorkflow(this, args[0], args[1], true, invoke)
          : invoke();
      };
  }

  /**
   * Runs a workflow in its span context and observes completion while preserving
   * the original return value or thrown error.
   */
  private _traceWorkflow<R>(
    target: Runnables.Runnable,
    input: unknown,
    options: Parameters<Runnables.RunnableSequence['batch']>[1],
    batch: boolean,
    invoke: () => R
  ): R {
    const parent = context.active();
    if (
      !this.isEnabled() ||
      isTracingSuppressed(parent) ||
      isInternalWorkflow(target)
    )
      return invoke();
    let state: WorkflowState | undefined;
    let isGraphAdapter = false;
    try {
      // LangGraph sets omitSequenceTags on internal node/channel-writer
      // sequences (e.g. PregelNode.getNode()) to omit seq:step:* callback tags.
      // Skip these internal adapters rather than reporting them as workflows.
      isGraphAdapter =
        'omitSequenceTags' in target && target.omitSequenceTags === true;
      if (!isGraphAdapter) {
        state = this._startWorkflow(target, input, options, batch, parent);
      }
    } catch {
      this._diag.warn('LangChain: could not start operation telemetry');
    }
    if (!state)
      return isGraphAdapter
        ? this._withGraphContext(options, invoke)
        : invoke();
    const active = state;
    let result: R;
    try {
      result = context.with(active.invocation.getContext(), invoke);
    } catch (error) {
      this._end(active, undefined, { error });
      throw error;
    }
    try {
      if (result instanceof Promise) {
        void result.then(
          value => this._end(active, value),
          error => this._end(active, undefined, { error })
        );
      } else {
        this._end(active, result);
      }
    } catch {
      this._diag.warn('LangChain: could not observe operation result');
      this._end(active);
    }
    return result;
  }

  private _startWorkflow(
    target: object,
    input: unknown,
    options: unknown,
    batch: boolean,
    parent: Context
  ): WorkflowState {
    let telemetry: TelemetryHandler;
    try {
      telemetry = this._getTelemetry();
    } catch {
      // Keep workflow spans when the configured meter cannot create instruments.
      this._diag.warn('LangChain: retrying workflow telemetry without metrics');
      telemetry = this._createTelemetry({ getMeter: createNoopMeter });
    }
    return {
      invocation: telemetry.startLocalAgent({
        operationName: GEN_AI_OPERATION_NAME_VALUE_INVOKE_WORKFLOW,
        agentName:
          this._stringConfigValue(options, 'runName') ??
          this._stringConfigValue(target, 'name'),
        conversationId: this._conversationId(options),
        inputMessages: telemetry.shouldCaptureContent()
          ? snapshotInputMessages(input, this._diag)
          : undefined,
        parentContext: parent,
      }),
      batch,
      ending: false,
    };
  }

  private _startAgent(
    graph: object,
    input: unknown,
    options: unknown,
    parentContext: Context,
    generatedMessages?: WeakSet<object>
  ) {
    const telemetry = this._getTelemetry();
    const inputHistory = telemetry.shouldCaptureContent()
      ? ownValue(input, 'messages')
      : undefined;
    const invocation = telemetry.startLocalAgent({
      agentName: this._stringConfigValue(graph, 'name'),
      agentDescription: this._stringConfigValue(graph, 'description'),
      conversationId: this._conversationId(options),
      inputMessages:
        inputHistory != null
          ? parseInputMessages(
              Array.isArray(inputHistory) ? inputHistory : [inputHistory],
              this._diag
            )
          : undefined,
      parentContext,
    });
    return {
      context: invocation.getContext(),
      end: (output: unknown, failure?: { error: unknown }) => {
        if (failure) {
          invocation.fail({ errorType: this._errorType(failure.error) });
          return;
        }
        try {
          if (invocation.shouldCaptureContent()) {
            // The final agent state also contains input and intermediate tool
            // messages. Only its final answer is agent output.
            const history = ownValue(output, 'messages');
            const message: unknown = Array.isArray(history)
              ? history.at(-1)
              : undefined;
            const last =
              isRecord(message) && generatedMessages?.has(message)
                ? parseOutputMessages([message], this._diag)?.[0]
                : undefined;
            if (last?.role === 'assistant')
              invocation.addOutputMessages([last]);
          }
        } catch {
          this._diag.warn('LangChain: could not extract agent output');
        } finally {
          invocation.stop();
        }
      },
    };
  }

  private _conversationId(options: unknown): string | undefined {
    const configurable = this._configValue(options, 'configurable');
    const metadata = this._configValue(options, 'metadata');
    return [
      this._configValue(configurable, 'thread_id'),
      this._configValue(configurable, 'session_id'),
      this._configValue(configurable, 'conversation_id'),
      this._configValue(metadata, 'session_id'),
      this._configValue(metadata, 'thread_id'),
      this._configValue(metadata, 'conversation_id'),
    ].find(
      (value): value is string => typeof value === 'string' && value.length > 0
    );
  }

  private _stringConfigValue(target: unknown, key: string): string | undefined {
    const value = this._configValue(target, key);
    return typeof value === 'string' && value.trim() ? value : undefined;
  }

  /**
   * Reads an own configuration value without invoking getters, warning and
   * omitting accessor-backed properties to avoid affecting SDK behavior.
   */
  private _configValue(value: unknown, key: string): unknown {
    if (!isRecord(value)) return undefined;
    // The SDK owns reading its options. Observing accessors here can change
    // both their side effects and the effective values subsequently seen by it.
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && !('value' in descriptor)) {
      this._diag.warn(
        'LangChain: omitting accessor-backed configuration attribute'
      );
      return undefined;
    }
    return descriptor?.value;
  }

  private _errorType(error: unknown): string {
    try {
      const name = error instanceof Error ? error.name : undefined;
      if (typeof name === 'string' && name) return name;
    } catch {
      this._diag.warn('LangChain: could not classify operation failure');
    }
    return '_OTHER';
  }

  /**
   * Ends a workflow span once, recording failure details or opt-in output
   * content and logging telemetry errors without disrupting the application.
   */
  private _end(
    state: WorkflowState,
    output?: unknown,
    failure?: { error: unknown }
  ) {
    if (state.ending) return;
    state.ending = true;
    const { invocation, batch } = state;
    // Freeze the end before content extraction or metric recording adds overhead.
    const endTime = hrTime();
    try {
      if (!failure && invocation.shouldCaptureContent()) {
        const messages = batch
          ? parseBatchOutputMessages(output, this._diag)
          : parseOutputMessages(output, this._diag);
        if (messages) invocation.addOutputMessages(messages);
      }
    } catch {
      this._diag.warn('LangChain: could not extract operation telemetry');
    }
    try {
      if (failure)
        invocation.fail({ errorType: this._errorType(failure.error) }, endTime);
      else invocation.stop(endTime);
    } catch {
      this._diag.warn('LangChain: could not finish workflow telemetry');
    }
  }
}

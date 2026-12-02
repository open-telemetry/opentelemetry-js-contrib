/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import {
  context,
  createContextKey,
  diag,
  trace,
  SpanKind,
  SpanStatusCode,
  type Attributes,
  type Context,
  type Histogram,
  type HrTime,
  type MeterProvider,
  type Span,
  type TracerProvider,
} from '@opentelemetry/api';
import {
  hrTime,
  hrTimeDuration,
  hrTimeToSeconds,
  isTracingSuppressed,
} from '@opentelemetry/core';
import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { TelemetryHandler } from '@opentelemetry/genai-util';
import {
  ATTR_GEN_AI_AGENT_NAME,
  ATTR_GEN_AI_CONVERSATION_ID,
  ATTR_GEN_AI_INPUT_MESSAGES,
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_OPERATION_NAME_VALUE_INVOKE_WORKFLOW,
  METRIC_GEN_AI_INVOKE_AGENT_DURATION,
} from './semconv';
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
import type * as PregelModule from '@langchain/langgraph/pregel';
/** @knipignore */
import { PACKAGE_NAME, PACKAGE_VERSION } from './version';
import { LangChainInstrumentationConfig } from './types';
import {
  batchOutputMessages,
  isRecord,
  messages,
  parseInputMessages,
  parseOutputMessages,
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
  span: Span;
  context: Context;
  startTime: HrTime;
  durationHistogram: Histogram | undefined;
  metricAttributes: Attributes;
  capture: boolean;
  batch: boolean;
  ended: boolean;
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
  declare private _workflowDuration: Histogram | undefined;
  declare private _telemetry: TelemetryHandler | undefined;
  declare private _telemetryTracerProvider: TracerProvider | undefined;
  declare private _telemetryMeterProvider: MeterProvider | undefined;
  declare private _toolExecutors: Set<WeakRef<ToolExecutor>> | undefined;
  declare private _callbackManager: typeof CallbackManager | undefined;
  declare private _getGraphConfig:
    | (typeof import('@langchain/langgraph'))['getConfig']
    | undefined;

  constructor(config: LangChainInstrumentationConfig = {}) {
    super(PACKAGE_NAME, PACKAGE_VERSION, config);
    const env =
      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT?.trim();
    if (env) {
      this.setConfig({
        ...this.getConfig(),
        captureMessageContent: this._captureMode(env.toLowerCase()),
      });
    }
  }

  override setConfig(config: LangChainInstrumentationConfig = {}) {
    super.setConfig({
      ...config,
      captureMessageContent: this._captureMode(config.captureMessageContent),
    });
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
    return (this._telemetry ??= new TelemetryHandler({
      instrumentationName: PACKAGE_NAME,
      instrumentationVersion: PACKAGE_VERSION,
      tracerProvider: this._telemetryTracerProvider,
      meterProvider: this._telemetryMeterProvider,
      diag: this._diag,
      contentCaptureMode: this.getConfig().captureMessageContent ?? 'none',
    }));
  }

  override _updateMetricInstruments() {
    try {
      this._workflowDuration = this.meter.createHistogram(
        METRIC_GEN_AI_INVOKE_AGENT_DURATION,
        {
          description:
            'The end-to-end duration of a single in-process agent, workflow, or ' +
            'framework entrypoint invocation, from the moment the invocation starts until ' +
            'it emits the last chunk of its final response or terminates with an error.',
          unit: 's',
          advice: {
            explicitBucketBoundaries: [
              0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 12.8, 25.6, 51.2, 102.4, 204.8,
              409.6, 900, 1800, 3600, 7200, 14400, 43200, 86400,
            ],
          },
        }
      );
    } catch {
      this._workflowDuration = undefined;
      this._diag.warn('LangChain: could not create workflow duration metric');
    }
  }

  /**
   * Validates the content-capture mode, defaulting to no capture and warning
   * when an unsupported value is supplied.
   */
  private _captureMode(
    value: unknown
  ): NonNullable<LangChainInstrumentationConfig['captureMessageContent']> {
    if (value === undefined) return 'none';
    if (value === 'span_only' || value === 'none') return value;
    // The base constructor calls setConfig before its component logger exists.
    (this._diag ?? diag).warn(
      'LangChain: invalid captureMessageContent mode; using none'
    );
    return 'none';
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
        (module: Pick<typeof Runnables, 'mergeConfigs'>) => {
          this._patchMethod(
            module,
            'mergeConfigs',
            (owners, restore) => original =>
              new Proxy(original, {
                apply(target, receiver, args: Parameters<typeof original>) {
                  if (!hasEnabledOwner(owners, restore))
                    return Reflect.apply(target, receiver, args);
                  const result = Reflect.apply(target, receiver, args);
                  const call = agentCalls.getStore()?.preparing;
                  if (call && args[1] === call.options) call.resolved = result;
                  return result;
                },
              })
          );
        },
        module => this._unpatchMethod(module, 'mergeConfigs')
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
                  owner.getConfig().captureMessageContent === 'span_only'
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
                      return state.context;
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
    const patch: WorkflowPatch = {
      owners,
      restore: () => {
        if (owners.size !== 0 || target[method] !== wrapped) return;
        target[method] = original;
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
      | 'mergeConfigs'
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
      result = context.with(active.context, invoke);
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
    const capture = this.getConfig().captureMessageContent === 'span_only';
    const attributes = this._generateWorkflowAttributes(
      target,
      input,
      options,
      capture
    );
    const operation = GEN_AI_OPERATION_NAME_VALUE_INVOKE_WORKFLOW;
    const name = attributes[ATTR_GEN_AI_AGENT_NAME];
    const metricAttributes: Attributes = {
      [ATTR_GEN_AI_OPERATION_NAME]: operation,
    };
    if (typeof name === 'string')
      metricAttributes[ATTR_GEN_AI_AGENT_NAME] = name;
    const startTime = hrTime();
    const span = this.tracer.startSpan(
      name ? `${operation} ${name}` : operation,
      { kind: SpanKind.INTERNAL, attributes, startTime },
      parent
    );
    return {
      span,
      context: trace.setSpan(parent, span),
      startTime,
      durationHistogram: this._workflowDuration,
      metricAttributes,
      capture,
      batch,
      ended: false,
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

  private _generateWorkflowAttributes(
    target: object,
    input: unknown,
    options: unknown,
    capture: boolean
  ): Attributes {
    const conversation = this._conversationId(options);
    const name =
      this._stringConfigValue(options, 'runName') ??
      this._stringConfigValue(target, 'name');
    const attributes: Attributes = {
      [ATTR_GEN_AI_OPERATION_NAME]: GEN_AI_OPERATION_NAME_VALUE_INVOKE_WORKFLOW,
    };
    if (name !== undefined) attributes[ATTR_GEN_AI_AGENT_NAME] = name;
    if (conversation !== undefined)
      attributes[ATTR_GEN_AI_CONVERSATION_ID] = conversation;
    if (capture) {
      const content = messages(input, this._diag);
      if (content !== undefined)
        attributes[ATTR_GEN_AI_INPUT_MESSAGES] = content;
    }
    return attributes;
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
    if (state.ended) return;
    // Freeze the end before content extraction or metric recording adds overhead.
    const endTime = hrTime();
    state.ended = true;
    try {
      if (failure) {
        const name = this._errorType(failure.error);
        state.metricAttributes[ATTR_ERROR_TYPE] = name;
        state.span.setStatus({ code: SpanStatusCode.ERROR });
        state.span.setAttribute(ATTR_ERROR_TYPE, name);
      } else if (state.capture) {
        const content = state.batch
          ? batchOutputMessages(output, this._diag)
          : messages(output, this._diag, 'assistant');
        if (content !== undefined)
          state.span.setAttribute(ATTR_GEN_AI_OUTPUT_MESSAGES, content);
      }
    } catch {
      this._diag.warn('LangChain: could not extract operation telemetry');
    } finally {
      try {
        state.durationHistogram?.record(
          hrTimeToSeconds(hrTimeDuration(state.startTime, endTime)),
          state.metricAttributes,
          state.context
        );
      } catch {
        this._diag.warn('LangChain: could not record workflow duration');
      }
      try {
        state.span.end(endTime);
      } catch {
        this._diag.warn('LangChain: could not end operation telemetry');
      }
    }
  }
}

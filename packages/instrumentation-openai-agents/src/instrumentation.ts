/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
  isWrapped,
} from '@opentelemetry/instrumentation';
import {
  context,
  type MeterProvider,
  type TracerProvider,
} from '@opentelemetry/api';
import { TelemetryHandler } from '@opentelemetry/genai-util';
import type {
  OpenAIAgentsAgentLike,
  OpenAIAgentsModule,
  OpenAIAgentsRunnerInstance,
  OpenAIAgentsToolCallDetails,
  OpenAIAgentsToolLike,
  OpenAIAgentsTrace,
} from './internal-types';
import { asObject } from './extractors';
import {
  OPENAI_AGENTS_NESTED_RUN_CONTEXT_KEY,
  OPENAI_AGENTS_RUN_CONTEXT_KEY,
  OPENAI_AGENTS_USER_TRACE_CONTEXT_KEY,
  OpenAIAgentsTracingProcessor,
} from './processor';
import type { OpenAIAgentsInstrumentationConfig } from './types';
/** @knipignore */
import { PACKAGE_NAME, PACKAGE_VERSION } from './version';

type RegistrationMode = 'add' | 'replace';

/**
 * Instruments the OpenAI Agents SDK tracing lifecycle with OpenTelemetry.
 *
 * The SDK trace processor callbacks create the runner, agent, and tool
 * span hierarchy. Narrow wrappers around `Runner.run`, `withTrace`, and
 * `getOrCreateTrace` capture agent/tool metadata from runner lifecycle events
 * and cover rejected or streamed lifecycles where the SDK ends the trace before
 * reporting the failure or omits its trace-end callback.
 */
export class OpenAIAgentsInstrumentation extends InstrumentationBase<OpenAIAgentsInstrumentationConfig> {
  private _processor?: OpenAIAgentsTracingProcessor;
  declare private _telemetryHandler: TelemetryHandler | undefined;
  declare private _tracerProvider: TracerProvider | undefined;
  declare private _meterProvider: MeterProvider | undefined;
  private _module?: OpenAIAgentsModule;
  private _registeredModule?: OpenAIAgentsModule;
  private _registered = false;
  private _registrationMode?: RegistrationMode;
  private readonly _attachedRunners = new WeakSet<object>();

  constructor(config: OpenAIAgentsInstrumentationConfig = {}) {
    super(PACKAGE_NAME, PACKAGE_VERSION, config);
  }

  override setConfig(config: OpenAIAgentsInstrumentationConfig = {}): void {
    let disableOpenAITraceExport = !!config.disableOpenAITraceExport;
    if (
      this._registered &&
      this._registrationMode &&
      disableOpenAITraceExport !== (this._registrationMode === 'replace')
    ) {
      this._diag.warn(
        'disableOpenAITraceExport cannot be changed after the OpenAI Agents trace processor is registered; keeping the existing registration mode'
      );
      disableOpenAITraceExport = this._registrationMode === 'replace';
    }
    const normalizedConfig: OpenAIAgentsInstrumentationConfig = {
      ...config,
      disableOpenAITraceExport,
    };
    super.setConfig(normalizedConfig);
    this._telemetryHandler = undefined;
    if (this._module && this.isEnabled()) {
      this._registerProcessor(this._module);
    }
  }

  override setTracerProvider(tracerProvider: TracerProvider): void {
    super.setTracerProvider(tracerProvider);
    this._tracerProvider = tracerProvider;
    this._telemetryHandler = undefined;
  }

  override setMeterProvider(meterProvider: MeterProvider): void {
    super.setMeterProvider(meterProvider);
    this._meterProvider = meterProvider;
    this._telemetryHandler = undefined;
  }

  protected init(): InstrumentationNodeModuleDefinition[] {
    return [
      new InstrumentationNodeModuleDefinition(
        '@openai/agents',
        ['>=0.14.0 <1'],
        moduleExports => {
          const agents = this._normalizeModule(moduleExports);
          if (!agents) {
            this._diag.warn(
              'Could not find the OpenAI Agents tracing processor API'
            );
            return moduleExports;
          }

          this._module = agents;
          if (this._registeredModule !== agents) {
            this._registered = false;
            this._registrationMode = undefined;
          }
          this._getProcessor().setEnabled(true);
          this._registerProcessor(agents);
          this._patchRunner(agents);
          this._patchWithTrace(agents);
          this._patchGetOrCreateTrace(agents);
          return moduleExports;
        },
        moduleExports => {
          const agents = this._normalizeModule(moduleExports);
          if (agents && isWrapped(agents.Runner.prototype.run)) {
            this._unwrap(agents.Runner.prototype, 'run');
          }
          if (agents && isWrapped(agents.withTrace)) {
            this._unwrap(agents, 'withTrace');
          }
          if (agents && isWrapped(agents.getOrCreateTrace)) {
            this._unwrap(agents, 'getOrCreateTrace');
          }
          this._processor?.setEnabled(false);
          this._module = undefined;
        }
      ),
    ];
  }

  private _getTelemetryHandler(): TelemetryHandler {
    return (this._telemetryHandler ??= new TelemetryHandler({
      instrumentationName: PACKAGE_NAME,
      instrumentationVersion: PACKAGE_VERSION,
      tracerProvider: this._tracerProvider,
      meterProvider: this._meterProvider,
      diag: this._diag,
      config: this.getConfig(),
    }));
  }

  private _getProcessor(): OpenAIAgentsTracingProcessor {
    if (!this._processor) {
      this._processor = new OpenAIAgentsTracingProcessor(
        () => this._getTelemetryHandler(),
        this._diag
      );
    }
    return this._processor;
  }

  private _registerProcessor(agents: OpenAIAgentsModule): void {
    const processor = this._getProcessor();
    const desiredMode: RegistrationMode = this.getConfig()
      .disableOpenAITraceExport
      ? 'replace'
      : 'add';

    if (this._registered) {
      return;
    }

    if (desiredMode === 'replace') {
      agents.setTraceProcessors([processor]);
    } else {
      agents.addTraceProcessor(processor);
    }
    this._registered = true;
    this._registeredModule = agents;
    this._registrationMode = desiredMode;
  }

  private _patchRunner(agents: OpenAIAgentsModule): void {
    if (isWrapped(agents.Runner.prototype.run)) {
      this._unwrap(agents.Runner.prototype, 'run');
    }
    const processor = this._getProcessor();
    const instrumentation = this;
    this._wrap(agents.Runner.prototype, 'run', original => {
      return function patchedRun(
        this: OpenAIAgentsRunnerInstance,
        ...args: unknown[]
      ) {
        // Trace processor callbacks remain the primary instrumentation path.
        // The SDK can end its trace before Runner.run rejects, or skip
        // onTraceEnd entirely. Optional task callbacks may also belong to a
        // caller-managed withTrace() scope, so use the owning run's boundary.
        const active = context.active();
        const isNested = active.getValue(OPENAI_AGENTS_RUN_CONTEXT_KEY) != null;
        const runToken = {};
        let runContext = active
          .deleteValue(OPENAI_AGENTS_USER_TRACE_CONTEXT_KEY)
          .setValue(OPENAI_AGENTS_RUN_CONTEXT_KEY, runToken);
        if (isNested) {
          runContext = runContext.setValue(
            OPENAI_AGENTS_NESTED_RUN_CONTEXT_KEY,
            true
          );
        }

        instrumentation._attachRunnerEventsOnce(this, agents, processor);

        return context.with(runContext, async () => {
          const firstAgent = asObject<OpenAIAgentsAgentLike>(args[0]);
          if (firstAgent) {
            processor.onAgentMetadata(firstAgent);
          }
          try {
            const result = await original.apply(this, args);
            OpenAIAgentsInstrumentation._watchStreamCompletion(
              result,
              runToken,
              // A caller-managed trace exists before the run token does, so
              // the active trace id is the only way to find its record.
              agents.getCurrentTrace()?.traceId,
              processor
            );
            processor.onRunEnd(runToken);
            return result;
          } catch (error) {
            processor.onRunError(runToken, error);
            throw error;
          }
        });
      };
    });
  }

  private _attachRunnerEventsOnce(
    runner: OpenAIAgentsRunnerInstance | undefined,
    agents: OpenAIAgentsModule,
    processor: OpenAIAgentsTracingProcessor
  ): void {
    if (
      !runner ||
      typeof runner !== 'object' ||
      typeof runner.on !== 'function' ||
      this._attachedRunners.has(runner)
    ) {
      return;
    }
    this._attachedRunners.add(runner);
    runner.on('agent_start', (_ctx: unknown, agent: unknown) => {
      if (!this.isEnabled()) {
        return;
      }
      const parsedAgent = asObject<OpenAIAgentsAgentLike>(agent);
      if (parsedAgent) {
        processor.onAgentMetadata(parsedAgent);
      }
    });
    runner.on(
      'agent_handoff',
      (_ctx: unknown, _fromAgent: unknown, toAgent: unknown) => {
        if (!this.isEnabled()) {
          return;
        }
        const parsedAgent = asObject<OpenAIAgentsAgentLike>(toAgent);
        if (parsedAgent) {
          processor.onAgentMetadata(parsedAgent);
        }
      }
    );
    runner.on(
      'agent_tool_start',
      (_ctx: unknown, _agent: unknown, tool: unknown, details: unknown) => {
        if (!this.isEnabled()) {
          return;
        }
        const currentSpanId =
          typeof agents.getCurrentSpan === 'function'
            ? agents.getCurrentSpan()?.spanId
            : undefined;
        processor.onToolCallMetadata(
          currentSpanId,
          asObject<OpenAIAgentsToolLike>(tool),
          asObject<OpenAIAgentsToolCallDetails>(details)
        );
      }
    );
  }

  private static _watchStreamCompletion(
    result: unknown,
    runToken: object,
    traceId: string | undefined,
    processor: OpenAIAgentsTracingProcessor
  ): void {
    if (!result || typeof result !== 'object') {
      return;
    }
    const completed = (result as { completed?: unknown }).completed;
    if (
      !completed ||
      typeof completed !== 'object' ||
      typeof (completed as PromiseLike<unknown>).then !== 'function'
    ) {
      return;
    }
    // A streamed run resolves before its stream finishes, so the run trace has
    // to stay open until the stream settles for a late failure to land on it.
    processor.onRunStreamStart(runToken, traceId);
    void Promise.resolve(completed).then(
      () => {
        processor.onRunStreamSettled(runToken);
      },
      error => {
        processor.onRunStreamSettled(
          runToken,
          error ?? new Error('stream failed')
        );
      }
    );
  }

  private _patchWithTrace(agents: OpenAIAgentsModule): void {
    if (isWrapped(agents.withTrace)) {
      this._unwrap(agents, 'withTrace');
    }
    const processor = this._getProcessor();
    this._wrap(agents, 'withTrace', original => {
      return function patchedWithTrace(this: unknown, ...args: unknown[]) {
        const callback = args[1];
        if (typeof callback !== 'function') {
          return original.apply(this, args as Parameters<typeof original>);
        }
        const active = context.active();
        args[1] = async (trace: unknown) => {
          return context.with(
            context.active().deleteValue(OPENAI_AGENTS_USER_TRACE_CONTEXT_KEY),
            async () => {
              try {
                return await callback(trace);
              } catch (error) {
                processor.onTraceError(trace as OpenAIAgentsTrace, error);
                throw error;
              }
            }
          );
        };
        return context.with(
          active.setValue(OPENAI_AGENTS_USER_TRACE_CONTEXT_KEY, true),
          () => original.apply(this, args as Parameters<typeof original>)
        );
      };
    });
  }

  private _patchGetOrCreateTrace(agents: OpenAIAgentsModule): void {
    if (isWrapped(agents.getOrCreateTrace)) {
      this._unwrap(agents, 'getOrCreateTrace');
    }
    const processor = this._getProcessor();
    this._wrap(agents, 'getOrCreateTrace', original => {
      return function patchedGetOrCreateTrace(
        this: unknown,
        ...args: unknown[]
      ) {
        const callback = args[0];
        if (typeof callback !== 'function') {
          return original.apply(this, args as Parameters<typeof original>);
        }
        // A reused outer trace stays under its owner's lifecycle: the caller
        // may catch this rejection and keep the trace going, so only a trace
        // this call creates is ended here.
        const active = context.active();
        const outerTrace = agents.getCurrentTrace();
        args[0] = async () => {
          return context.with(
            context.active().deleteValue(OPENAI_AGENTS_USER_TRACE_CONTEXT_KEY),
            async () => {
              try {
                return await callback();
              } catch (error) {
                const trace = agents.getCurrentTrace();
                if (trace && trace !== outerTrace) {
                  processor.onTraceError(trace, error);
                }
                throw error;
              }
            }
          );
        };
        if (!outerTrace) {
          return context.with(
            active.setValue(OPENAI_AGENTS_USER_TRACE_CONTEXT_KEY, true),
            () => original.apply(this, args as Parameters<typeof original>)
          );
        }
        return original.apply(this, args as Parameters<typeof original>);
      };
    });
  }

  private _normalizeModule(
    moduleExports: unknown
  ): OpenAIAgentsModule | undefined {
    if (this._isOpenAIAgentsModule(moduleExports)) {
      return moduleExports;
    }
    if (
      moduleExports &&
      typeof moduleExports === 'object' &&
      'default' in moduleExports &&
      this._isOpenAIAgentsModule(moduleExports.default)
    ) {
      return moduleExports.default;
    }
    return undefined;
  }

  private _isOpenAIAgentsModule(value: unknown): value is OpenAIAgentsModule {
    if (!value || (typeof value !== 'object' && typeof value !== 'function')) {
      return false;
    }
    const candidate = value as Partial<OpenAIAgentsModule>;
    return (
      typeof candidate.addTraceProcessor === 'function' &&
      typeof candidate.setTraceProcessors === 'function' &&
      typeof candidate.withTrace === 'function' &&
      typeof candidate.getOrCreateTrace === 'function' &&
      typeof candidate.getCurrentTrace === 'function' &&
      typeof candidate.Runner === 'function' &&
      typeof candidate.Runner.prototype?.run === 'function'
    );
  }
}

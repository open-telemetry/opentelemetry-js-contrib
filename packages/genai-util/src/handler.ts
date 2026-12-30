/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  diag,
  metrics,
  trace,
  type Attributes,
  type Context,
  type Counter,
  type DiagLogger,
  type Histogram,
  type Meter,
  type MeterProvider,
  type Tracer,
  type TracerProvider,
} from '@opentelemetry/api';
import { getStringFromEnv } from '@opentelemetry/core';
import {
  CONTENT_CAPTURE_MODE,
  ENV_GENAI_CAPTURE_CONTENT,
  parseContentCaptureMode,
} from './environment-variables';
import {
  LocalAgentInvocation,
  RemoteAgentInvocation,
} from './invocations/agent';
import { EmbeddingInvocation } from './invocations/embedding';
import { InferenceInvocation } from './invocations/inference';
import { RetrievalInvocation } from './invocations/retrieval';
import { ToolInvocation } from './invocations/tool';
import {
  createCacheReadInputTokenUsageCounter,
  createCacheWriteInputTokenUsageCounter,
  createClientInvokeAgentDurationHistogram,
  createDurationHistogram,
  createEmbeddingsDurationHistogram,
  createEmbeddingsInputTokenOperationHistogram,
  createExecuteToolDurationHistogram,
  createInferenceDurationHistogram,
  createInputTokenOperationHistogram,
  createInputTokenUsageCounter,
  createInvokeAgentDurationHistogram,
  createInvokeAgentInferenceCallsHistogram,
  createInvokeAgentToolCallsHistogram,
  createOutputTokenOperationHistogram,
  createOutputTokenUsageCounter,
  createReasoningOutputTokenUsageCounter,
  createRetrievalDurationHistogram,
  createTimePerOutputChunkHistogram,
  createTimeToFirstChunkHistogram,
} from './metrics';
import {
  ATTR_GEN_AI_TOKEN_MODALITY,
  GEN_AI_SCHEMA_URL,
  GEN_AI_TOKEN_MODALITY_VALUE_AUDIO,
  GEN_AI_TOKEN_MODALITY_VALUE_IMAGE,
  GEN_AI_TOKEN_MODALITY_VALUE_TEXT,
  GEN_AI_TOKEN_MODALITY_VALUE_UNKNOWN,
} from './semconv';
import {
  wrapAsyncStream,
  type AsyncStream,
  type AsyncStreamWrapperOptions,
} from './stream';
import type {
  ContentCaptureMode,
  EmbeddingInvocationOptions,
  GenAIInstrumentationConfig,
  InferenceInvocationOptions,
  LocalAgentInvocationOptions,
  RemoteAgentInvocationOptions,
  RetrievalInvocationOptions,
  TokenCountsByModality,
  TokenModality,
  TokenUsageDetails,
  ToolInvocationOptions,
} from './types';
import { inferMissingModalityCounts } from './utils';

/**
 * Options for initializing a TelemetryHandler.
 *
 * @experimental This interface is experimental and subject to change.
 */
export interface TelemetryHandlerOptions {
  /**
   * Name of the instrumentation emitting the telemetry, used as the OpenTelemetry
   * instrumentation scope name (e.g. `'@opentelemetry/instrumentation-openai'`).
   *
   * Required so that telemetry is always attributable to the instrumentation that
   * produced it rather than to this shared utility package.
   */
  instrumentationName: string;
  /**
   * Version of the instrumentation emitting the telemetry, used as the OpenTelemetry
   * instrumentation scope version.
   */
  instrumentationVersion: string;
  /** TracerProvider instance used to create the tracer. If not provided, standard global tracer provider is used. */
  tracerProvider?: TracerProvider;
  /** MeterProvider instance used to create the meter. If not provided, standard global meter provider is used. */
  meterProvider?: MeterProvider;
  /** Diagnostic logger. */
  diag?: DiagLogger;
  /** Instrumentation configuration. */
  config?: GenAIInstrumentationConfig;
}

const ALL_TOKEN_MODALITIES: readonly TokenModality[] = [
  GEN_AI_TOKEN_MODALITY_VALUE_TEXT,
  GEN_AI_TOKEN_MODALITY_VALUE_AUDIO,
  GEN_AI_TOKEN_MODALITY_VALUE_IMAGE,
  GEN_AI_TOKEN_MODALITY_VALUE_UNKNOWN,
];

/**
 * Central lifecycle handler and façade for GenAI telemetry collection.
 *
 * @experimental This class is experimental and subject to change.
 */
export class TelemetryHandler {
  private _tracer: Tracer;
  private _meter: Meter;
  private _diag: DiagLogger;
  private readonly _configContentCaptureMode: ContentCaptureMode | undefined;
  private _hasEvaluatedEnv = false;
  private _lastEnvVal: string | undefined;
  private _cachedEnvMode: ContentCaptureMode | undefined;
  private readonly _operationDurationHistogram: Histogram;
  private readonly _inferenceDurationHistogram: Histogram;
  private readonly _embeddingsDurationHistogram: Histogram;
  private readonly _embeddingsInputTokenOperationHistogram: Histogram;
  private readonly _inputTokenOperationHistogram: Histogram;
  private readonly _outputTokenOperationHistogram: Histogram;
  private readonly _inputTokenUsageCounter: Counter;
  private readonly _outputTokenUsageCounter: Counter;
  private readonly _cacheReadInputTokenUsageCounter: Counter;
  private readonly _cacheWriteInputTokenUsageCounter: Counter;
  private readonly _reasoningOutputTokenUsageCounter: Counter;
  private readonly _timeToFirstChunkHistogram: Histogram;
  private readonly _timePerOutputChunkHistogram: Histogram;
  private readonly _executeToolDurationHistogram: Histogram;
  private readonly _retrievalDurationHistogram?: Histogram;
  private readonly _invokeAgentDurationHistogram: Histogram;
  private readonly _invokeAgentInferenceCallsHistogram: Histogram;
  private readonly _invokeAgentToolCallsHistogram: Histogram;
  private readonly _clientInvokeAgentDurationHistogram: Histogram;

  constructor(options: TelemetryHandlerOptions) {
    const { instrumentationName, instrumentationVersion } = options;

    const tracerProvider = options.tracerProvider ?? trace.getTracerProvider();
    this._tracer = tracerProvider.getTracer(
      instrumentationName,
      instrumentationVersion,
      { schemaUrl: GEN_AI_SCHEMA_URL }
    );

    const meterProvider = options.meterProvider ?? metrics.getMeterProvider();
    this._meter = meterProvider.getMeter(
      instrumentationName,
      instrumentationVersion,
      { schemaUrl: GEN_AI_SCHEMA_URL }
    );

    this._diag = options.diag ?? diag;
    this._configContentCaptureMode =
      options.config?.captureContent !== undefined
        ? parseContentCaptureMode(options.config.captureContent, this._diag)
        : undefined;

    this._operationDurationHistogram = createDurationHistogram(this._meter);
    this._inferenceDurationHistogram = createInferenceDurationHistogram(
      this._meter
    );
    this._embeddingsDurationHistogram = createEmbeddingsDurationHistogram(
      this._meter
    );
    this._embeddingsInputTokenOperationHistogram =
      createEmbeddingsInputTokenOperationHistogram(this._meter);
    this._inputTokenOperationHistogram = createInputTokenOperationHistogram(
      this._meter
    );
    this._outputTokenOperationHistogram = createOutputTokenOperationHistogram(
      this._meter
    );
    this._inputTokenUsageCounter = createInputTokenUsageCounter(this._meter);
    this._outputTokenUsageCounter = createOutputTokenUsageCounter(this._meter);
    this._cacheReadInputTokenUsageCounter =
      createCacheReadInputTokenUsageCounter(this._meter);
    this._cacheWriteInputTokenUsageCounter =
      createCacheWriteInputTokenUsageCounter(this._meter);
    this._reasoningOutputTokenUsageCounter =
      createReasoningOutputTokenUsageCounter(this._meter);
    this._timeToFirstChunkHistogram = createTimeToFirstChunkHistogram(
      this._meter
    );
    this._timePerOutputChunkHistogram = createTimePerOutputChunkHistogram(
      this._meter
    );
    this._executeToolDurationHistogram = createExecuteToolDurationHistogram(
      this._meter
    );
    try {
      this._retrievalDurationHistogram = createRetrievalDurationHistogram(
        this._meter
      );
    } catch (err) {
      this._diag.error(
        'Failed to create gen_ai.retrieval.duration histogram',
        err
      );
    }
    this._invokeAgentDurationHistogram = createInvokeAgentDurationHistogram(
      this._meter
    );
    this._invokeAgentInferenceCallsHistogram =
      createInvokeAgentInferenceCallsHistogram(this._meter);
    this._invokeAgentToolCallsHistogram = createInvokeAgentToolCallsHistogram(
      this._meter
    );
    this._clientInvokeAgentDurationHistogram =
      createClientInvokeAgentDurationHistogram(this._meter);
  }

  /**
   * Return the Tracer instance.
   */
  public getTracer(): Tracer {
    return this._tracer;
  }

  /**
   * Return the Meter instance.
   */
  public getMeter(): Meter {
    return this._meter;
  }

  /**
   * Return the DiagLogger instance.
   */
  public getDiag(): DiagLogger {
    return this._diag;
  }

  /**
   * Return the active ContentCaptureMode.
   *
   * Precedence:
   * 1. Explicit `config.captureContent` when provided (allows per-instrumentation
   *    overrides, including opting out with `'no_content'` while the env var is
   *    `'SPAN_ONLY'`).
   * 2. `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` evaluated dynamically so
   *    environment changes take effect without recreating the handler.
   * 3. Default `'no_content'`.
   */
  public getContentCaptureMode(): ContentCaptureMode {
    if (this._configContentCaptureMode !== undefined) {
      return this._configContentCaptureMode;
    }
    const envVal = getStringFromEnv(ENV_GENAI_CAPTURE_CONTENT);
    if (!this._hasEvaluatedEnv || envVal !== this._lastEnvVal) {
      this._hasEvaluatedEnv = true;
      this._lastEnvVal = envVal;
      this._cachedEnvMode =
        envVal !== undefined
          ? parseContentCaptureMode(envVal, this._diag)
          : undefined;
    }
    return this._cachedEnvMode ?? CONTENT_CAPTURE_MODE.NO_CONTENT;
  }

  /**
   * Return whether content (prompts, completions, system instructions, tool
   * definitions, tool calls, etc.) should be captured.
   */
  public shouldCaptureContent(): boolean {
    return this.getContentCaptureMode() !== CONTENT_CAPTURE_MODE.NO_CONTENT;
  }

  /**
   * Start an LLM / GenAI inference invocation.
   *
   * The returned invocation owns its span: complete it with `stop()` or `fail()`.
   */
  public startInference(
    options: InferenceInvocationOptions
  ): InferenceInvocation {
    return new InferenceInvocation(this, options);
  }

  /**
   * Start an Embedding invocation.
   *
   * The returned invocation owns its span: complete it with `stop()` or `fail()`.
   */
  public startEmbedding(
    options: EmbeddingInvocationOptions
  ): EmbeddingInvocation {
    return new EmbeddingInvocation(this, options);
  }

  /**
   * Start a Tool execution invocation.
   *
   * The returned invocation owns its span: complete it with `stop()` or `fail()`.
   */
  public startTool(options: ToolInvocationOptions): ToolInvocation {
    return new ToolInvocation(this, options);
  }

  /** Start a framework retrieval operation. Complete it with `stop()` or `fail()`. */
  public startRetrieval(
    options: RetrievalInvocationOptions
  ): RetrievalInvocation {
    return new RetrievalInvocation(this, options);
  }

  /**
   * Start an in-process Agent, Workflow, or Framework Entrypoint invocation
   * (`gen_ai.invoke_agent.internal`, `SpanKind.INTERNAL`).
   *
   * The returned invocation owns its span: complete it with `stop()` or `fail()`.
   */
  public startLocalAgent(
    options: LocalAgentInvocationOptions = {}
  ): LocalAgentInvocation {
    return new LocalAgentInvocation(this, options);
  }

  /**
   * Start a remote client Agent invocation (`gen_ai.client.invoke_agent`,
   * `SpanKind.CLIENT`).
   *
   * The returned invocation owns its span: complete it with `stop()` or `fail()`.
   */
  public startRemoteAgent(
    options: RemoteAgentInvocationOptions
  ): RemoteAgentInvocation {
    return new RemoteAgentInvocation(this, options);
  }

  /**
   * Wrap any async iterable stream with telemetry instrumentation.
   */
  public wrapAsyncStream<
    TStream extends AsyncStream<TChunk>,
    TChunk = TStream extends AsyncIterable<infer C> ? C : unknown,
  >(stream: TStream, options: AsyncStreamWrapperOptions<TChunk>): TStream {
    return wrapAsyncStream(stream, options);
  }

  /**
   * Record the `gen_ai.client.operation.duration` metric for generic GenAI
   * client operations.
   *
   * Per semantic conventions, this metric SHOULD NOT be reported for inference,
   * embeddings, execute tool, invoke agent, or retrieval operations; use
   * {@link recordInferenceDuration}, {@link recordEmbeddingsDuration},
   * {@link recordExecuteToolDuration}, or {@link recordClientInvokeAgentDuration}
   * instead.
   *
   * @param durationSeconds - The duration of the operation, in seconds.
   * @param attributes - Metric attributes.
   * @param context - Context used to associate an exemplar with the
   *   measurement. Pass the invocation's context explicitly, since the
   *   measurement is often recorded after the invocation's context is no
   *   longer active. Defaults to the currently active context.
   */
  public recordOperationDuration(
    durationSeconds: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._operationDurationHistogram.record(
      durationSeconds,
      attributes,
      context
    );
  }

  /**
   * Record the `gen_ai.client.inference.duration` metric for a model inference operation.
   *
   * @param durationSeconds - The duration of the inference operation, in seconds.
   * @param attributes - Metric attributes, including `error.type` when the operation failed.
   * @param context - Context used to associate an exemplar with the measurement.
   *   Defaults to the currently active context.
   */
  public recordInferenceDuration(
    durationSeconds: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._inferenceDurationHistogram.record(
      durationSeconds,
      attributes,
      context
    );
  }

  /**
   * Record the `gen_ai.client.embeddings.duration` metric for an embeddings operation.
   *
   * @param durationSeconds - The duration of the embeddings operation, in seconds.
   * @param attributes - Metric attributes, including `error.type` when the operation failed.
   * @param context - Context used to associate an exemplar with the measurement.
   *   Defaults to the currently active context.
   */
  public recordEmbeddingsDuration(
    durationSeconds: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._embeddingsDurationHistogram.record(
      durationSeconds,
      attributes,
      context
    );
  }

  /**
   * Record the `gen_ai.client.embeddings.operation.input_tokens` metric for a
   * single embeddings operation.
   *
   * If `inputTokens` is `undefined`, a value of `0` is recorded per semantic
   * conventions. Negative counts are skipped.
   *
   * @param inputTokens - Input token count of the operation, or `undefined` if not reported.
   * @param attributes - Metric attributes, including `error.type` when the operation failed.
   * @param context - Context used to associate an exemplar with the measurement.
   *   Defaults to the currently active context.
   */
  public recordEmbeddingsTokenUsage(
    inputTokens: number | undefined,
    attributes?: Attributes,
    context?: Context
  ): void {
    const tokens = inputTokens ?? 0;
    if (tokens >= 0) {
      this._embeddingsInputTokenOperationHistogram.record(
        tokens,
        attributes,
        context
      );
    }
  }

  /**
   * Record the token usage metrics of a single inference operation.
   *
   * Call once per operation with its final usage. Input and output tokens are
   * recorded on both metric families defined by the semantic conventions:
   * - `gen_ai.client.inference.operation.*` histograms record the per-operation
   *   total, defaulting missing or `undefined` counts to `0` (negative counts
   *   are skipped).
   * - `gen_ai.client.inference.usage.*` counters record strictly positive
   *   (`> 0`) token counts only, per semantic conventions. The `input_tokens`,
   *   `output_tokens`, `cache_read.input_tokens`, and `cache_write.input_tokens`
   *   counters are split by `gen_ai.token.modality`, while
   *   `reasoning.output_tokens` is recorded without `gen_ai.token.modality`.
   *
   * Intended to be called by {@link InferenceInvocation} when the invocation
   * ends.
   *
   * @param usage - Token counts of the operation, or undefined if not reported.
   * @param attributes - Metric attributes, including `error.type` when the
   *   operation failed.
   * @param context - Context used to associate an exemplar with the
   *   measurement. Defaults to the currently active context.
   */
  public recordInferenceTokenUsage(
    usage: TokenUsageDetails | undefined,
    attributes?: Attributes,
    context?: Context
  ): void {
    // Record operation-level input tokens on histogram, defaulting missing counts to 0.
    const inputTokens = usage?.inputTokenCount ?? 0;
    if (inputTokens >= 0) {
      this._inputTokenOperationHistogram.record(
        inputTokens,
        attributes,
        context
      );
    }

    // Record operation-level output tokens on histogram, defaulting missing counts to 0.
    const outputTokens = usage?.outputTokenCount ?? 0;
    if (outputTokens >= 0) {
      this._outputTokenOperationHistogram.record(
        outputTokens,
        attributes,
        context
      );
    }

    const effectiveUsage = usage
      ? inferMissingModalityCounts(usage)
      : undefined;
    const modalityUsage = effectiveUsage?.tokenUsageByModality;

    this.recordTokenUsageCounter(
      this._inputTokenUsageCounter,
      modalityUsage?.inputTokens,
      attributes,
      context
    );
    this.recordTokenUsageCounter(
      this._outputTokenUsageCounter,
      modalityUsage?.outputTokens,
      attributes,
      context
    );
    this.recordTokenUsageCounter(
      this._cacheReadInputTokenUsageCounter,
      modalityUsage?.cacheReadTokens,
      attributes,
      context
    );
    this.recordTokenUsageCounter(
      this._cacheWriteInputTokenUsageCounter,
      modalityUsage?.cacheWriteTokens,
      attributes,
      context
    );

    // Reasoning output tokens are not split by `gen_ai.token.modality`.
    this.recordReasoningTokenUsage(
      effectiveUsage?.reasoningTokenCount,
      attributes,
      context
    );
  }

  /**
   * Record the `gen_ai.client.inference.time_to_first_chunk` metric for streaming responses.
   *
   * @param durationSeconds - Time elapsed until the first chunk, in seconds.
   * @param attributes - Metric attributes.
   * @param context - Context used to associate an exemplar with the
   *   measurement. Defaults to the currently active context.
   */
  public recordTimeToFirstChunk(
    durationSeconds: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._timeToFirstChunkHistogram.record(
      durationSeconds,
      attributes,
      context
    );
  }

  /**
   * Record the `gen_ai.client.inference.time_per_output_chunk` metric for streaming responses.
   *
   * Called once per output chunk after the first, with the time elapsed since the
   * previous chunk.
   *
   * @param durationSeconds - Time elapsed between this chunk and the previous one, in
   *   seconds.
   * @param attributes - Metric attributes.
   * @param context - Context used to associate an exemplar with the
   *   measurement. Defaults to the currently active context.
   */
  public recordTimePerOutputChunk(
    durationSeconds: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._timePerOutputChunkHistogram.record(
      durationSeconds,
      attributes,
      context
    );
  }

  /**
   * Record the `gen_ai.execute_tool.duration` metric for a single tool execution.
   *
   * @param durationSeconds - The duration of the tool execution, in seconds.
   * @param attributes - Metric attributes.
   * @param context - Context used to associate an exemplar with the
   *   measurement. Pass the invocation's context explicitly, since the
   *   measurement is often recorded after the invocation's context is no
   *   longer active. Defaults to the currently active context.
   */
  public recordExecuteToolDuration(
    durationSeconds: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._executeToolDurationHistogram.record(
      durationSeconds,
      attributes,
      context
    );
  }

  /**
   * Record the `gen_ai.retrieval.duration` metric for a single retrieval.
   *
   * @param durationSeconds - The duration of the retrieval, in seconds.
   * @param attributes - Metric attributes.
   * @param context - Context used to associate an exemplar with the
   *   measurement. Defaults to the currently active context. Pass the
   *   invocation's context explicitly if it is no longer active.
   */
  public recordRetrievalDuration(
    durationSeconds: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._retrievalDurationHistogram?.record(
      durationSeconds,
      attributes,
      context
    );
  }

  /**
   * Record the `gen_ai.invoke_agent.duration` metric for an in-process agent, workflow,
   * or framework entrypoint invocation.
   *
   * @param durationSeconds - The duration of the invocation, in seconds.
   * @param attributes - Metric attributes.
   * @param context - Context used to associate an exemplar with the measurement.
   */
  public recordInvokeAgentDuration(
    durationSeconds: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._invokeAgentDurationHistogram.record(
      durationSeconds,
      attributes,
      context
    );
  }

  /**
   * Record the `gen_ai.invoke_agent.inference_calls` metric for an in-process agent,
   * workflow, or framework entrypoint invocation.
   *
   * @param count - The number of inference calls made during the invocation.
   * @param attributes - Metric attributes.
   * @param context - Context used to associate an exemplar with the measurement.
   */
  public recordInvokeAgentInferenceCalls(
    count: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._invokeAgentInferenceCallsHistogram.record(count, attributes, context);
  }

  /**
   * Record the `gen_ai.invoke_agent.tool_calls` metric for an in-process agent,
   * workflow, or framework entrypoint invocation.
   *
   * @param count - The number of tool calls made during the invocation.
   * @param attributes - Metric attributes.
   * @param context - Context used to associate an exemplar with the measurement.
   */
  public recordInvokeAgentToolCalls(
    count: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._invokeAgentToolCallsHistogram.record(count, attributes, context);
  }

  /**
   * Record the `gen_ai.client.invoke_agent.duration` metric for a remote client agent
   * invocation.
   *
   * @param durationSeconds - The duration of the remote agent invocation, in seconds.
   * @param attributes - Metric attributes.
   * @param context - Context used to associate an exemplar with the measurement.
   */
  public recordClientInvokeAgentDuration(
    durationSeconds: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    this._clientInvokeAgentDurationHistogram.record(
      durationSeconds,
      attributes,
      context
    );
  }

  /**
   * Record a token usage counter across reported modalities.
   *
   * Per semantic conventions, each usage counter measurement MUST be a known,
   * strictly positive (`> 0`) modality contribution; zero, negative, and
   * unreported counts are omitted.
   */
  private recordTokenUsageCounter(
    tokenCounter: Counter,
    counts?: TokenCountsByModality,
    attributes?: Attributes,
    context?: Context
  ): void {
    if (!counts) {
      return;
    }

    for (const modality of ALL_TOKEN_MODALITIES) {
      const count = counts[modality];
      if (isPositiveTokenCount(count)) {
        tokenCounter.add(
          count,
          {
            ...attributes,
            [ATTR_GEN_AI_TOKEN_MODALITY]: modality,
          },
          context
        );
      }
    }
  }

  /**
   * Record reasoning output token usage (`gen_ai.client.inference.usage.reasoning.output_tokens`).
   *
   * Per semantic conventions, reasoning token usage is not broken down by
   * `gen_ai.token.modality`, and each measurement MUST be strictly positive (`> 0`).
   */
  private recordReasoningTokenUsage(
    count?: number,
    attributes?: Attributes,
    context?: Context
  ): void {
    if (isPositiveTokenCount(count)) {
      this._reasoningOutputTokenUsageCounter.add(count, attributes, context);
    }
  }
}

/**
 * Return whether `value` is a strictly positive token count to record on a
 * usage counter: counts `> 0` are recorded, while `0`, negative, and
 * `undefined` values are omitted.
 */
function isPositiveTokenCount(value: number | undefined): value is number {
  // The Metrics SDK only rejects < 0; guard > 0 to avoid exporting 0-valued series or warnings.
  return value !== undefined && value > 0;
}

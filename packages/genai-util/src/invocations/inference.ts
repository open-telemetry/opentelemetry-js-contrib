/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  SpanKind,
  type Attributes,
  type HrTime,
  type TimeInput,
} from '@opentelemetry/api';
import {
  hrTime,
  hrTimeDuration,
  hrTimeToSeconds,
  timeInputToHrTime,
} from '@opentelemetry/core';
import {
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
} from '@opentelemetry/semantic-conventions';
import {
  ATTR_GEN_AI_CONVERSATION_ID,
  ATTR_GEN_AI_INPUT_MESSAGES,
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_OUTPUT_MESSAGES,
  ATTR_GEN_AI_PROVIDER_NAME,
  ATTR_GEN_AI_REQUEST_MODEL,
  ATTR_GEN_AI_REQUEST_STREAM,
  ATTR_GEN_AI_RESPONSE_FINISH_REASONS,
  ATTR_GEN_AI_RESPONSE_ID,
  ATTR_GEN_AI_RESPONSE_MODEL,
  ATTR_GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK,
  ATTR_GEN_AI_SYSTEM_INSTRUCTIONS,
  ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
  ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  GEN_AI_FINISH_REASON_VALUE_ERROR,
  GEN_AI_FINISH_REASON_VALUE_INTERRUPTED,
  GEN_AI_OPERATION_NAME_VALUE_CHAT,
} from '../semconv';
import type {
  ContentCaptureMode,
  FinishReason,
  InferenceInvocationOptions,
  InputMessages,
  OutputMessages,
  StreamEnd,
  SystemInstructions,
  TokenUsageDetails,
} from '../types';
import {
  formatInputMessages,
  formatOutputMessages,
  formatSystemInstructions,
  getRequestOptionsAttributes,
  mergeTokenUsageDetails,
  inferMissingModalityCounts,
} from '../utils';
import type { TelemetryHandler } from '../handler';
import { BaseInvocation } from './base';

/**
 * Build the span attributes that are known when the inference span is started.
 *
 * These are passed to the span at creation time so that they are visible to samplers.
 * Content attributes (system instructions, input/output messages) are intentionally
 * excluded: they are serialized once when the invocation ends.
 */
function buildInitialAttributes(
  options: InferenceInvocationOptions,
  operationName: string
): Attributes {
  const attrs: Attributes = {
    ...options.attributes,
    ...getRequestOptionsAttributes(options.requestOptions),
    [ATTR_GEN_AI_PROVIDER_NAME]: options.providerName,
    [ATTR_GEN_AI_OPERATION_NAME]: operationName,
  };

  if (options.requestModel) {
    attrs[ATTR_GEN_AI_REQUEST_MODEL] = options.requestModel;
  }

  if (options.conversationId) {
    attrs[ATTR_GEN_AI_CONVERSATION_ID] = options.conversationId;
  }

  if (options.serverAddress) {
    attrs[ATTR_SERVER_ADDRESS] = options.serverAddress;
    if (options.serverPort !== undefined) {
      attrs[ATTR_SERVER_PORT] = options.serverPort;
    }
  }

  return attrs;
}

/**
 * Format a GenAI span name for an inference invocation adhering to
 * OpenTelemetry semantic conventions.
 *
 * Format: `{gen_ai.operation.name} {gen_ai.request.model}` when model is present,
 * or `{gen_ai.operation.name}` when model is omitted.
 *
 * @param operationName - The GenAI operation name.
 * @param requestModel - Optional model name requested.
 * @returns Standardized span name string.
 */
function getInferenceSpanName(
  operationName: string,
  requestModel?: string
): string {
  const model = requestModel?.trim();
  return model ? `${operationName} ${model}` : operationName;
}

/**
 * Manages the lifecycle and telemetry of an LLM / GenAI inference operation.
 *
 * @experimental This class is experimental and subject to change.
 */
export class InferenceInvocation extends BaseInvocation {
  private readonly _providerName: string;
  private readonly _operationName: string;
  private readonly _requestModel?: string;
  private readonly _serverAddress?: string;
  private readonly _serverPort?: number;
  private readonly _contentCaptureMode: ContentCaptureMode;
  private _responseModel?: string;
  private _finishReasons?: FinishReason[];
  private _usage?: TokenUsageDetails;
  private _inputMessages?: InputMessages;
  private _outputMessages?: OutputMessages;
  private _systemInstructions?: SystemInstructions;
  private _lastChunkTime?: HrTime;
  /**
   * Whether the response was observed as a stream, through
   * {@link recordStreamChunk} or {@link recordStreamEnd}. Requesting a stream
   * alone does not set it: a caller that never reads the stream has no finish
   * reason to report, missing or otherwise.
   */
  private _streamObserved = false;
  /** How the observed stream ended, as first reported to {@link recordStreamEnd}. */
  private _streamEnd?: StreamEnd;

  /**
   * Start an inference invocation, creating and starting the underlying span.
   *
   * @param handler Handler providing the tracer, meter, and completion hooks.
   * @param options Request details, parent context, and initial attributes.
   */
  constructor(handler: TelemetryHandler, options: InferenceInvocationOptions) {
    const operationName =
      options.operationName ?? GEN_AI_OPERATION_NAME_VALUE_CHAT;

    super(getInferenceSpanName(operationName, options.requestModel), handler, {
      kind: SpanKind.CLIENT,
      attributes: buildInitialAttributes(options, operationName),
      metricAttributes: options.metricAttributes,
      context: options.parentContext,
      startTime: options.startTime,
    });

    this._providerName = options.providerName;
    this._operationName = operationName;
    this._requestModel = options.requestModel;
    this._serverAddress = options.serverAddress;
    this._serverPort = options.serverPort;
    this._contentCaptureMode = handler.getContentCaptureMode();
    this._inputMessages = options.inputMessages
      ? [...options.inputMessages]
      : undefined;
    this._systemInstructions = options.systemInstructions;
  }

  /**
   * Set the request streaming attribute to true.
   *
   * This is a convenience method for the case when the user is streaming the response.
   */
  public setStreaming(): this {
    this.setAttribute(ATTR_GEN_AI_REQUEST_STREAM, true);
    return this;
  }

  /**
   * Set the model name that produced the response.
   */
  public setResponseModel(model: string): this {
    this._responseModel = model;
    this._span.setAttribute(ATTR_GEN_AI_RESPONSE_MODEL, model);
    return this;
  }

  /**
   * Set the response identifier.
   */
  public setResponseId(id: string): this {
    this._span.setAttribute(ATTR_GEN_AI_RESPONSE_ID, id);
    return this;
  }

  /**
   * Set finish reasons for the response choices.
   *
   * Finalized onto `gen_ai.response.finish_reasons` when the invocation ends. Any
   * expected choice position whose finish reason was not received (`''`, or omitted
   * when fewer reasons than expected choices are supplied) is reported as `'error'`.
   */
  public setFinishReasons(reasons: readonly FinishReason[]): this {
    this._finishReasons = [...reasons];
    return this;
  }

  /**
   * Record token usage details.
   *
   * May be called multiple times (e.g. when a streaming provider reports input
   * and output tokens in separate events). Only fields that are defined in
   * `usage` are updated; previously recorded values for other fields are kept.
   * Nested `tokenUsageByModality` fields are merged incrementally.
   * The span attributes and the token usage metrics are both derived from the
   * merged usage once, when the invocation ends, so they always agree.
   *
   * Note (applied to the merged usage when the invocation ends):
   * - If `tokenUsageByModality` is provided, any missing modality token counts
   *   are inferred using the total counts (if available) and attributed to the
   *   modality 'unknown'.
   * - If fields are already defined, they are not modified.
   *
   * @param usage - Token usage details reported by the provider.
   */
  public setUsage(usage: TokenUsageDetails): this {
    this._usage = mergeTokenUsageDetails(this._usage, usage);
    return this;
  }

  /**
   * Add input messages to the invocation.
   *
   * May be called multiple times; messages are accumulated and serialized once when
   * the invocation ends.
   */
  public addInputMessages(messages: InputMessages): this {
    (this._inputMessages ??= []).push(...messages);
    return this;
  }

  /**
   * Add output messages to the invocation.
   *
   * May be called multiple times; messages are accumulated and serialized once when
   * the invocation ends.
   */
  public addOutputMessages(messages: OutputMessages): this {
    (this._outputMessages ??= []).push(...messages);
    return this;
  }

  /**
   * Set system instructions, replacing any previously set value.
   *
   * Serialized once when the invocation ends.
   */
  public setSystemInstructions(instructions: SystemInstructions): this {
    this._systemInstructions = instructions;
    return this;
  }

  /**
   * Record one streamed output chunk arriving.
   *
   * The first call marks the request as streaming and records time-to-first-chunk
   * (measured from the invocation start); each later call records the gap since the
   * previous chunk as time-per-output-chunk. Calls after the invocation has ended are
   * ignored.
   *
   * @param chunkTime - Time when the chunk arrived, or `undefined` to use the current time.
   */
  public recordStreamChunk(chunkTime?: TimeInput): this {
    if (this._isEnded) {
      return this;
    }

    const now = chunkTime != null ? timeInputToHrTime(chunkTime) : hrTime();
    const isFirstChunk = this._lastChunkTime === undefined;
    const gap = Math.max(
      0,
      hrTimeToSeconds(
        hrTimeDuration(this._lastChunkTime ?? this._startTime, now)
      )
    );
    this._lastChunkTime = now;
    const attrs = this._getMetricAttributes();

    if (isFirstChunk) {
      this.setStreaming();
      this._streamObserved = true;
      this._span.setAttribute(ATTR_GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK, gap);
      this._handler.recordTimeToFirstChunk(gap, attrs, this._context);
    } else {
      this._handler.recordTimePerOutputChunk(gap, attrs, this._context);
    }
    return this;
  }

  /**
   * Record how the streamed response ended, which decides the finish reason
   * reported for any choice that did not receive one:
   *
   * - `'complete'`: the stream ran to its end. A missing finish reason means it
   *   ended unexpectedly, and is reported as `'error'`.
   * - `'interrupted'`: the caller closed or disposed of the stream before its
   *   end, without an error. A missing finish reason is reported as
   *   `'interrupted'`.
   *
   * Only the first call counts, and calls after the invocation has ended are
   * ignored. {@link wrapAsyncStream} calls this itself.
   *
   * @experimental This method is experimental and subject to change.
   */
  public recordStreamEnd(end: StreamEnd = 'complete'): this {
    if (this._isEnded || this._streamEnd !== undefined) {
      return this;
    }
    this._streamObserved = true;
    this._streamEnd = end;
    return this;
  }

  /**
   * Semantic convention dimensions shared by all metrics recorded for this invocation.
   *
   * Caller-supplied metric attributes override these; see
   * {@link BaseInvocation._getMetricAttributes}.
   */
  protected override _getSemconvMetricAttributes(): Attributes {
    const metricAttrs: Attributes = {
      [ATTR_GEN_AI_PROVIDER_NAME]: this._providerName,
      [ATTR_GEN_AI_OPERATION_NAME]: this._operationName,
    };
    if (this._requestModel) {
      metricAttrs[ATTR_GEN_AI_REQUEST_MODEL] = this._requestModel;
    }
    if (this._responseModel) {
      metricAttrs[ATTR_GEN_AI_RESPONSE_MODEL] = this._responseModel;
    }
    if (this._serverAddress) {
      metricAttrs[ATTR_SERVER_ADDRESS] = this._serverAddress;
      if (this._serverPort !== undefined) {
        metricAttrs[ATTR_SERVER_PORT] = this._serverPort;
      }
    }
    return metricAttrs;
  }

  protected override _recordMetrics(
    durationSec: number,
    errorType?: string
  ): void {
    // The invocation context is passed explicitly: metrics are recorded while the
    // invocation's context may no longer be active, and exemplars must still point
    // at the invocation span.
    this._handler.recordOperationDuration(
      durationSec,
      this._getMetricAttributes(errorType),
      this._context
    );

    // Token metrics do not define `error.type`, even for failed operations.
    this._handler.recordInferenceTokenUsage(
      this._usage,
      this._getMetricAttributes(),
      this._context
    );
  }

  /**
   * Finalize finish reasons, token usage, and serialize the invocation's content
   * onto the span.
   *
   * Token usage is finalized here (before `_recordMetrics` runs) so that the
   * span attributes and the token metrics are derived from the same merged usage.
   *
   * All content, including content supplied at start, is serialized once here rather
   * than on every `add*` / `set*` call, since messages may be added repeatedly and
   * only the final value is exported.
   */
  protected override _onInvocationEnd(
    _endTime: HrTime,
    errorType?: string
  ): void {
    // A successful call that reported no finish reasons and whose stream, if
    // any, was never observed has nothing to report. Otherwise each missing
    // reason is 'interrupted' if the caller closed the stream early, and
    // 'error' if the call failed or the stream ended without one.
    if (
      this._finishReasons !== undefined ||
      errorType !== undefined ||
      this._streamObserved
    ) {
      this._setFinishReasonsAttribute(
        errorType === undefined && this._streamEnd === 'interrupted'
          ? GEN_AI_FINISH_REASON_VALUE_INTERRUPTED
          : GEN_AI_FINISH_REASON_VALUE_ERROR
      );
    }

    if (this._usage) {
      this._usage = inferMissingModalityCounts(this._usage);
      this.setUsageAttributes(this._usage);
    }

    if (this._contentCaptureMode !== 'span_only') {
      return;
    }

    const systemInstructions = formatSystemInstructions(
      this._systemInstructions
    );
    if (systemInstructions) {
      this._span.setAttribute(
        ATTR_GEN_AI_SYSTEM_INSTRUCTIONS,
        systemInstructions
      );
    }

    const inputMessages = formatInputMessages(this._inputMessages);
    if (inputMessages) {
      this._span.setAttribute(ATTR_GEN_AI_INPUT_MESSAGES, inputMessages);
    }

    const outputMessages = formatOutputMessages(this._outputMessages);
    if (outputMessages) {
      this._span.setAttribute(ATTR_GEN_AI_OUTPUT_MESSAGES, outputMessages);
    }
  }

  /**
   * Populate `gen_ai.response.finish_reasons` on the span, filling any expected
   * choice position that did not receive a finish reason with `missingReason`.
   */
  private _setFinishReasonsAttribute(missingReason: FinishReason): void {
    const expectedCount = Math.max(
      1,
      this._outputMessages?.length ?? 0,
      this._finishReasons?.length ?? 0
    );
    const reasons: FinishReason[] = [];
    for (let i = 0; i < expectedCount; i++) {
      const reason = this._finishReasons?.[i];
      reasons.push(reason != null && reason !== '' ? reason : missingReason);
    }
    this._span.setAttribute(ATTR_GEN_AI_RESPONSE_FINISH_REASONS, reasons);
  }

  /**
   * Set the `gen_ai.usage.*` span attributes for every field defined in `usage`.
   *
   * An explicitly reported `0` is recorded on {@link ATTR_GEN_AI_USAGE_INPUT_TOKENS}
   * and {@link ATTR_GEN_AI_USAGE_OUTPUT_TOKENS}. An explicitly reported count of `0`
   * is not recorded on {@link ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS},
   * {@link ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS}, or
   * {@link ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS}.
   * `undefined` or negative values are never recorded.
   */
  private setUsageAttributes(usage: TokenUsageDetails): void {
    this.setTokenUsageAttributeIfPositiveZeroInclusive(
      ATTR_GEN_AI_USAGE_INPUT_TOKENS,
      usage.inputTokenCount
    );
    this.setTokenUsageAttributeIfPositiveZeroInclusive(
      ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
      usage.outputTokenCount
    );
    this.setTokenUsageAttributeIfPositive(
      ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
      usage.reasoningTokenCount
    );
    this.setTokenUsageAttributeIfPositive(
      ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
      usage.cacheReadTokenCount
    );
    this.setTokenUsageAttributeIfPositive(
      ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS,
      usage.cacheWriteTokenCount
    );
  }

  private setTokenUsageAttributeIfPositiveZeroInclusive(
    key: string,
    tokenCount: number | undefined
  ): void {
    if (tokenCount !== undefined && tokenCount >= 0) {
      this._span.setAttribute(key, tokenCount);
    }
  }

  private setTokenUsageAttributeIfPositive(
    key: string,
    tokenCount: number | undefined
  ): void {
    if (tokenCount !== undefined && tokenCount > 0) {
      this._span.setAttribute(key, tokenCount);
    }
  }
}

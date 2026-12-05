/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { SpanKind, type Attributes, type HrTime } from '@opentelemetry/api';
import {
  ATTR_GEN_AI_AGENT_NAME,
  ATTR_GEN_AI_CONVERSATION_ID,
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_TOOL_CALL_ARGUMENTS,
  ATTR_GEN_AI_TOOL_CALL_ID,
  ATTR_GEN_AI_TOOL_CALL_RESULT,
  ATTR_GEN_AI_TOOL_DESCRIPTION,
  ATTR_GEN_AI_TOOL_NAME,
  ATTR_GEN_AI_TOOL_TYPE,
  ATTR_GEN_AI_TRANSFER_MODE,
  ATTR_GEN_AI_TRANSFER_TARGET_NAME,
  GEN_AI_OPERATION_NAME_VALUE_EXECUTE_TOOL,
} from '../semconv';
import type {
  ContentCaptureMode,
  ToolInvocationOptions,
  ToolType,
  TransferMode,
} from '../types';
import { CONTENT_CAPTURE_MODE } from '../environment-variables';
import { serializeContent } from '../utils';
import type { TelemetryHandler } from '../handler';
import { BaseInvocation } from './base';

const UNKNOWN_TOOL_NAME = 'unknown';

function nonEmptyString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Build the span attributes that are known when the tool span is started.
 *
 * These are passed to the span at creation time so that they are visible to samplers.
 * The semantic convention attributes are applied after the caller's custom attributes so
 * that a caller cannot accidentally overwrite the required `gen_ai.operation.name` and
 * `gen_ai.tool.name`; use `operationName` to override the operation name deliberately.
 *
 * `gen_ai.agent.name` is resolved here rather than after the span starts because the
 * semantic conventions list it, alongside `gen_ai.operation.name`, as an attribute that
 * SHOULD be available to samplers at span creation time.
 */
function buildInitialAttributes(
  options: ToolInvocationOptions,
  operationName: string,
  toolName: string,
  contentCaptureMode: ContentCaptureMode
): Attributes {
  const attrs: Attributes = {
    ...options.attributes,
    [ATTR_GEN_AI_OPERATION_NAME]: operationName,
    [ATTR_GEN_AI_TOOL_NAME]: toolName,
  };

  if (options.agentName) {
    attrs[ATTR_GEN_AI_AGENT_NAME] = options.agentName;
  }
  if (options.conversationId) {
    attrs[ATTR_GEN_AI_CONVERSATION_ID] = options.conversationId;
  }
  const toolDescription = nonEmptyString(options.toolDescription);
  if (toolDescription) {
    attrs[ATTR_GEN_AI_TOOL_DESCRIPTION] = toolDescription;
  }
  if (options.toolCallId) {
    attrs[ATTR_GEN_AI_TOOL_CALL_ID] = options.toolCallId;
  }
  if (options.toolType) {
    attrs[ATTR_GEN_AI_TOOL_TYPE] = options.toolType;
  }
  if (
    options.toolArguments !== undefined &&
    contentCaptureMode === CONTENT_CAPTURE_MODE.SPAN_ONLY
  ) {
    const formatted = serializeContent(options.toolArguments);
    if (formatted) {
      attrs[ATTR_GEN_AI_TOOL_CALL_ARGUMENTS] = formatted;
    }
  }

  return attrs;
}

/**
 * Manages the lifecycle and telemetry of a Tool execution.
 *
 * @experimental This class is experimental and subject to change.
 */
export class ToolInvocation extends BaseInvocation {
  private readonly _contentCaptureMode: ContentCaptureMode;
  private readonly _operationName: string;
  private _toolName: string;
  private readonly _toolType?: ToolType;
  private readonly _agentName?: string;
  private _transferMode?: TransferMode;
  private _transferTargetName?: string;
  private _result?: unknown;

  /**
   * Start a tool execution invocation, creating and starting the underlying span.
   *
   * Tool executions run in-process, so the span is created with {@link SpanKind.INTERNAL}.
   *
   * @param handler Handler providing the tracer, meter, and completion hooks.
   * @param options Tool details, parent context, and initial attributes.
   */
  constructor(handler: TelemetryHandler, options: ToolInvocationOptions) {
    const contentCaptureMode = handler.getContentCaptureMode();
    const operationName =
      options.operationName ?? GEN_AI_OPERATION_NAME_VALUE_EXECUTE_TOOL;
    const toolName = nonEmptyString(options.toolName) ?? UNKNOWN_TOOL_NAME;
    const spanName = `${operationName} ${toolName}`;

    // Span name follows `{gen_ai.operation.name} {gen_ai.tool.name}` (using `'unknown'`
    // when `toolName` is blank), built from the resolved operation name so overriding it
    // cannot leave the span name out of sync with `gen_ai.tool.name` or metrics.
    super(spanName, handler, {
      kind: SpanKind.INTERNAL,
      attributes: buildInitialAttributes(
        options,
        operationName,
        toolName,
        contentCaptureMode
      ),
      metricAttributes: options.metricAttributes,
      context: options.parentContext,
      startTime: options.startTime,
    });

    this._contentCaptureMode = contentCaptureMode;
    this._operationName = operationName;
    this._toolName = toolName;
    this._toolType = options.toolType;
    this._agentName = options.agentName;
    const transferMode = nonEmptyString(options.transferMode);
    if (transferMode) {
      this._transferMode = transferMode as TransferMode;
      this._transferTargetName = nonEmptyString(options.transferTargetName);
    }
  }

  /**
   * Update the tool name (`gen_ai.tool.name`), span name, and duration metric
   * dimension when the final tool name is only known after span start.
   * Empty or whitespace-only names are ignored.
   */
  public setToolName(name: string): this {
    if (this._isEnded) {
      return this;
    }
    const trimmed = nonEmptyString(name);
    if (!trimmed) {
      return this;
    }
    this._toolName = trimmed;
    this._span.setAttribute(ATTR_GEN_AI_TOOL_NAME, trimmed);
    this._span.updateName(`${this._operationName} ${trimmed}`);
    return this;
  }

  /**
   * Set the unique identifier of the tool call (`gen_ai.tool.call.id`).
   * Empty strings are ignored; non-empty IDs are recorded verbatim.
   */
  public setToolCallId(id: string): this {
    if (this._isEnded) {
      return this;
    }
    if (id) {
      this._span.setAttribute(ATTR_GEN_AI_TOOL_CALL_ID, id);
    }
    return this;
  }

  /**
   * Set the description of the tool (`gen_ai.tool.description`).
   * Empty or whitespace-only values are ignored.
   */
  public setToolDescription(description: string): this {
    if (this._isEnded) {
      return this;
    }
    const trimmed = nonEmptyString(description);
    if (trimmed) {
      this._span.setAttribute(ATTR_GEN_AI_TOOL_DESCRIPTION, trimmed);
    }
    return this;
  }

  /**
   * Record the arguments passed to the tool call (`gen_ai.tool.call.arguments`).
   *
   * Useful for callback-based SDKs where tool arguments are populated after the
   * tool span has already started. Serialized immediately onto the span when
   * `contentCaptureMode` is `'span_only'`.
   */
  public setArguments(args: unknown): this {
    if (
      this._isEnded ||
      this._contentCaptureMode !== CONTENT_CAPTURE_MODE.SPAN_ONLY
    ) {
      return this;
    }
    const formatted = serializeContent(args);
    if (formatted) {
      this._span.setAttribute(ATTR_GEN_AI_TOOL_CALL_ARGUMENTS, formatted);
    }
    return this;
  }

  /**
   * Record the value returned by the tool call (`gen_ai.tool.call.result`).
   *
   * Per the semantic conventions this attribute describes the result of a *successful*
   * execution, so it should not be called on the error path; report failures with
   * {@link fail} instead.
   */
  public setResult(result: unknown): this {
    if (this._isEnded) {
      return this;
    }
    this._result = result;
    return this;
  }

  /**
   * Mark this tool invocation as an agent transfer (`gen_ai.transfer.mode` and
   * optionally `gen_ai.transfer.target.name`).
   * Empty or whitespace-only modes are ignored. Calling without a target clears
   * any previously set transfer target name; finalized onto the span when the
   * invocation ends.
   */
  public setTransfer(mode: TransferMode, targetName?: string): this {
    if (this._isEnded) {
      return this;
    }
    const trimmedMode = nonEmptyString(mode);
    if (!trimmedMode) {
      return this;
    }
    this._transferMode = trimmedMode as TransferMode;
    this._transferTargetName = nonEmptyString(targetName);
    return this;
  }

  /**
   * Semantic convention dimensions for `gen_ai.execute_tool.duration`:
   * `gen_ai.tool.name` (required) and `gen_ai.agent.name` / `gen_ai.tool.type` when
   * known. Caller-supplied metric attributes override these; see
   * {@link BaseInvocation._getMetricAttributes}.
   */
  protected override _getSemconvMetricAttributes(): Attributes {
    const metricAttrs: Attributes = {
      [ATTR_GEN_AI_TOOL_NAME]: this._toolName,
    };
    if (this._agentName) {
      metricAttrs[ATTR_GEN_AI_AGENT_NAME] = this._agentName;
    }
    if (this._toolType) {
      metricAttrs[ATTR_GEN_AI_TOOL_TYPE] = this._toolType;
    }
    return metricAttrs;
  }

  /**
   * Record `gen_ai.execute_tool.duration`, with `error.type` on failure.
   */
  protected override _recordMetrics(
    durationSec: number,
    errorType?: string
  ): void {
    const metricAttrs = this._getMetricAttributes(errorType);

    // The invocation context is passed explicitly: metrics are recorded while the
    // invocation's context may no longer be active, and exemplars must still point
    // at the invocation span.
    this._handler.recordExecuteToolDuration(
      durationSec,
      metricAttrs,
      this._context
    );
  }

  /**
   * Hook for subclasses to emit invocation specific telemetry.
   */
  protected override _onInvocationEnd(
    _endTime: HrTime,
    _errorType?: string
  ): void {
    if (this._transferMode) {
      this._span.setAttribute(ATTR_GEN_AI_TRANSFER_MODE, this._transferMode);
      if (this._transferTargetName) {
        this._span.setAttribute(
          ATTR_GEN_AI_TRANSFER_TARGET_NAME,
          this._transferTargetName
        );
      }
    }

    // Set the result if it is set and invocation completed successfully
    if (_errorType === undefined) {
      if (
        this._result !== undefined &&
        this._contentCaptureMode === CONTENT_CAPTURE_MODE.SPAN_ONLY
      ) {
        const formatted = serializeContent(this._result);
        if (formatted) {
          this._span.setAttribute(ATTR_GEN_AI_TOOL_CALL_RESULT, formatted);
        }
      }
    }
  }
}

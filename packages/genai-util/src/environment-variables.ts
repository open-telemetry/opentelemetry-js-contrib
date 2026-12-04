/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { diag, type DiagLogger } from '@opentelemetry/api';
import { getStringFromEnv } from '@opentelemetry/core';
import type { ContentCaptureMode } from './types';

/**
 * Supported content capture modes.
 *
 * NOTE: Event-based modes (`event_only`, `span_and_event`) from the GenAI
 * semantic conventions are not yet supported because `@opentelemetry/api-logs`
 * is not stable.
 */
export const CONTENT_CAPTURE_MODE = {
  NONE: 'none',
  SPAN_ONLY: 'span_only',
} as const;

/**
 * Environment variable controlling capture of message content (prompt/completion).
 *
 * Accepted values (case-insensitive):
 * - `'span_only'`, `'span'` → `'span_only'`
 * - `'none'`, `'no_content'` (or any unsupported/unrecognized non-empty value) → `'none'`
 * - Unset, empty (`''`), or whitespace-only → falls back to programmatic config (default `'none'`)
 */
export const ENV_GENAI_CAPTURE_MESSAGE_CONTENT =
  'OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT' as const;

/**
 * Parse an arbitrary input value into a valid ContentCaptureMode.
 *
 * Maps `'span_only'` and `'span'` (case-insensitive) to `'span_only'`, and
 * `'none'`, `'no_content'`, or any other value to `'none'`.
 * Logs a warning via `diagLogger` when an unsupported (`'span_and_event'`, `'event_only'`)
 * or unrecognized value falls back to `'none'`.
 *
 * @experimental This function is experimental and subject to change.
 */
export function parseContentCaptureMode(
  value: string | undefined | null,
  diagLogger: DiagLogger = diag
): ContentCaptureMode {
  if (value === undefined || value === null) {
    return CONTENT_CAPTURE_MODE.NONE;
  }

  const strVal = String(value).trim().toLowerCase();
  switch (strVal) {
    case 'span_only':
    case 'span':
      return CONTENT_CAPTURE_MODE.SPAN_ONLY;
    case 'none':
    case 'no_content':
    case '':
      return CONTENT_CAPTURE_MODE.NONE;
    case 'event_only':
    case 'span_and_event':
      diagLogger.warn(
        `Content capture mode '${strVal}' is not supported yet; falling back to 'none'`
      );
      return CONTENT_CAPTURE_MODE.NONE;
    default:
      diagLogger.warn(
        `Unrecognized content capture mode '${value}'; falling back to 'none'`
      );
      return CONTENT_CAPTURE_MODE.NONE;
  }
}

/**
 * Resolve effective ContentCaptureMode from an environment variable and fallback config.
 *
 * When the environment variable is set to a non-empty value, it takes precedence over
 * `configVal` (an unrecognized value warns and resolves to `'none'` rather than falling
 * back to `configVal`). If the environment variable is unset, empty, or whitespace-only,
 * `configVal` is parsed instead, defaulting to `'none'`.
 *
 * Note: {@link TelemetryHandler} bypasses this helper and the environment variable
 * when constructed with an explicit `options.contentCaptureMode`.
 *
 * @experimental This function is experimental and subject to change.
 */
export function getContentCaptureMode(
  configVal?: ContentCaptureMode,
  envVarName: string = ENV_GENAI_CAPTURE_MESSAGE_CONTENT,
  diagLogger: DiagLogger = diag
): ContentCaptureMode {
  const envVal = getStringFromEnv(envVarName);
  if (envVal !== undefined) {
    return parseContentCaptureMode(envVal, diagLogger);
  }
  return parseContentCaptureMode(configVal, diagLogger);
}

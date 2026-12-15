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
  NO_CONTENT: 'no_content',
  SPAN_ONLY: 'span_only',
} as const;

/**
 * Environment variable controlling capture of GenAI content (prompts,
 * completions, system instructions, tool definitions, tool call arguments and
 * results, etc.).
 */
export const ENV_GENAI_CAPTURE_CONTENT =
  'OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT' as const;

/**
 * Parse an arbitrary input value into a valid ContentCaptureMode.
 *
 * Parses values case-insensitively per GenAI semantic conventions. Currently
 * supports `'no_content'` and `'span_only'`; unrecognized or invalid values
 * log a warning and default to `'no_content'`.
 *
 * @experimental This function is experimental and subject to change.
 */
export function parseContentCaptureMode(
  value: unknown,
  diagLogger: DiagLogger = diag
): ContentCaptureMode {
  if (value === undefined || value === null) {
    return CONTENT_CAPTURE_MODE.NO_CONTENT;
  }

  if (typeof value !== 'string') {
    diagLogger.warn(
      'Invalid GenAI content capture mode; defaulting to no_content'
    );
    return CONTENT_CAPTURE_MODE.NO_CONTENT;
  }

  const strVal = value.trim().toLowerCase();
  switch (strVal) {
    case CONTENT_CAPTURE_MODE.SPAN_ONLY:
      return CONTENT_CAPTURE_MODE.SPAN_ONLY;
    case CONTENT_CAPTURE_MODE.NO_CONTENT:
    case '':
      return CONTENT_CAPTURE_MODE.NO_CONTENT;
    default:
      diagLogger.warn(
        'Invalid GenAI content capture mode; defaulting to no_content'
      );
      return CONTENT_CAPTURE_MODE.NO_CONTENT;
  }
}

/**
 * Resolve the effective {@link ContentCaptureMode} from explicit configuration
 * and the `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` environment variable.
 *
 * Instrumentations that already use `TelemetryHandler` should prefer
 * `handler.getContentCaptureMode()` / `handler.shouldCaptureContent()` (or
 * `invocation.shouldCaptureContent()` inside an active invocation), which
 * caches parsed environment lookups and deduplicates invalid-value warnings.
 *
 * Use this standalone helper for instrumentations or code paths that need the
 * standard content-capture resolution without instantiating a
 * `TelemetryHandler` (for example, unmigrated span paths that manage their own
 * tracer and meter, or checks performed before a handler is created).
 *
 * Precedence:
 * 1. Explicit programmatic configuration (`configVal !== undefined`), enabling
 *    per-instrumentation overrides (for example, opting a single
 *    instrumentation out with `'no_content'` while the env var is
 *    `'SPAN_ONLY'`).
 * 2. `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`, evaluated dynamically and
 *    parsed case-insensitively.
 * 3. Default `'no_content'`.
 *
 * @param configVal Optional explicit `captureContent` value from instrumentation config.
 * @param diagLogger Diagnostic logger for invalid-value warnings (defaults to global `diag`).
 * @experimental This function is experimental and subject to change.
 */
export function getContentCaptureMode(
  configVal?: ContentCaptureMode,
  diagLogger: DiagLogger = diag
): ContentCaptureMode {
  if (configVal !== undefined) {
    return parseContentCaptureMode(configVal, diagLogger);
  }
  const envVal = getStringFromEnv(ENV_GENAI_CAPTURE_CONTENT);
  if (envVal !== undefined) {
    return parseContentCaptureMode(envVal, diagLogger);
  }
  return CONTENT_CAPTURE_MODE.NO_CONTENT;
}

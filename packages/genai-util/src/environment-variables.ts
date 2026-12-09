/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { diag, type DiagLogger } from '@opentelemetry/api';
import { getStringFromEnv } from '@opentelemetry/core';
import type { ContentCaptureMode } from './types';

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
    return 'no_content';
  }

  if (typeof value !== 'string') {
    diagLogger.warn(
      'Invalid GenAI content capture mode; defaulting to no_content'
    );
    return 'no_content';
  }

  const strVal = value.trim().toLowerCase();
  switch (strVal) {
    case 'span_only':
      return 'span_only';
    case 'no_content':
    case '':
      return 'no_content';
    default:
      diagLogger.warn(
        'Invalid GenAI content capture mode; defaulting to no_content'
      );
      return 'no_content';
  }
}

/**
 * Resolve effective ContentCaptureMode based on explicit config and environment variable.
 *
 * The environment variable takes precedence over the explicit configuration value if set.
 * If the environment variable is unset, empty, or contains only whitespace, `configVal` is used.
 * Defaults to `'no_content'` if neither provides a valid capture mode.
 *
 * @experimental This function is experimental and subject to change.
 */
export function getContentCaptureMode(
  configVal?: ContentCaptureMode,
  envVarName: string = ENV_GENAI_CAPTURE_CONTENT,
  diagLogger: DiagLogger = diag
): ContentCaptureMode {
  const envVal = getStringFromEnv(envVarName);
  if (envVal !== undefined) {
    return parseContentCaptureMode(envVal, diagLogger);
  }
  return parseContentCaptureMode(configVal, diagLogger);
}

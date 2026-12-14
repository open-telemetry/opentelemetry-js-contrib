/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { SeverityNumber } from '@opentelemetry/api';

const SEVERITY_TEXT = /^(trace|debug|info|warn|error|fatal)[2-4]?$/;

/**
 * Returns the `SeverityNumber` for a lowercase severity name as used in
 * declarative config, such as `info` or `warn2`, or `undefined` if the name is
 * not one.
 */
export function severityNumberFromText(
  text: string
): SeverityNumber | undefined {
  if (!SEVERITY_TEXT.test(text)) {
    return undefined;
  }
  return SeverityNumber[text.toUpperCase() as keyof typeof SeverityNumber];
}

/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  context,
  propagation,
  trace,
  Span,
  ROOT_CONTEXT,
  TextMapPropagator,
  defaultTextMapSetter,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

const traceContextPropagator = new W3CTraceContextPropagator();
const TRACE_PARENT_HEADER = 'traceparent';

/**
 * Builds a W3C traceparent string from a span.
 * Returns undefined if the span context is invalid or tracing is suppressed.
 *
 * Format: "00-{traceId}-{spanId}-{flags}"
 * See: https://www.w3.org/TR/trace-context/#traceparent-header
 */
export function buildTraceparent(span: Span): string | undefined {
  const carrier: Record<string, string> = {};
  traceContextPropagator.inject(
    trace.setSpan(ROOT_CONTEXT, span),
    carrier,
    defaultTextMapSetter
  );
  return carrier[TRACE_PARENT_HEADER];
}

// NOTE: This function currently is returning false-positives
// in cases where comment characters appear in string literals
// ("SELECT '-- not a comment';" would return true, although has no comment)
function hasValidSqlComment(query: string): boolean {
  const indexOpeningDashDashComment = query.indexOf('--');
  if (indexOpeningDashDashComment >= 0) {
    return true;
  }

  const indexOpeningSlashComment = query.indexOf('/*');
  if (indexOpeningSlashComment < 0) {
    return false;
  }

  // The closing delimiter has to come after the opening one. Searching from
  // the start would also match a `*/` that appears before the `/*`.
  return (
    query.indexOf('*/', indexOpeningSlashComment) > indexOpeningSlashComment
  );
}

// sqlcommenter specification (https://google.github.io/sqlcommenter/spec/#value-serialization)
// expects us to URL encode based on the RFC 3986 spec (https://en.wikipedia.org/wiki/Percent-encoding),
// but encodeURIComponent does not handle some characters correctly (! ' ( ) *),
// which means we need special handling for this
// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/encodeURIComponent
function fixedEncodeURIComponent(str: string) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function addSqlCommenterComment(
  span: Span,
  query: string,
  propagator?: TextMapPropagator
): string {
  if (typeof query !== 'string' || query.length === 0) {
    return query;
  }

  // As per sqlcommenter spec we shall not add a comment if there already is a comment
  // in the query
  if (hasValidSqlComment(query)) {
    return query;
  }

  const activeContext = trace.setSpan(context.active(), span);
  const headers: { [key: string]: string } = {};
  try {
    if (propagator) {
      propagator.inject(activeContext, headers, defaultTextMapSetter);
    } else {
      propagation.inject(activeContext, headers, defaultTextMapSetter);
    }
  } catch {
    return query;
  }

  const keys = Object.keys(headers);

  if (keys.length === 0) {
    return query;
  }

  // sqlcommenter spec requires keys and values to be URL-encoded and pairs sorted lexicographically
  const commentString = keys
    .map(key => {
      const encodedKey = fixedEncodeURIComponent(key);
      const encodedValue = fixedEncodeURIComponent(headers[key]);
      return `${encodedKey}='${encodedValue}'`;
    })
    .sort()
    .join(',');

  return `${query} /*${commentString}*/`;
}

/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  Context,
  trace,
  propagation,
  isSpanContextValid,
  isValidSpanId,
  isValidTraceId,
  TextMapGetter,
  TextMapPropagator,
  TextMapSetter,
  TraceFlags,
} from '@opentelemetry/api';

/** OT header keys */
export const OT_TRACE_ID_HEADER = 'ot-tracer-traceid';
export const OT_SPAN_ID_HEADER = 'ot-tracer-spanid';
export const OT_SAMPLED_HEADER = 'ot-tracer-sampled';
export const OT_BAGGAGE_PREFIX = 'ot-baggage-';

// W3C Baggage limits (https://www.w3.org/TR/baggage/#limits), applied as a
// defense-in-depth measure to bound work on untrusted inbound headers.
const MAX_BAGGAGE_ENTRIES = 180;
const MAX_BAGGAGE_ENTRY_BYTES = 4096;
const MAX_BAGGAGE_TOTAL_BYTES = 8192;

const FIELDS = [OT_TRACE_ID_HEADER, OT_SPAN_ID_HEADER, OT_SAMPLED_HEADER];
const PADDING = '0'.repeat(16);

function readHeader(
  carrier: unknown,
  getter: TextMapGetter,
  key: string
): string {
  let header = getter.get(carrier, key);
  if (Array.isArray(header)) [header] = header;
  return header || '';
}

const VALID_HEADER_NAME_CHARS = /^[\^_`a-zA-Z\-0-9!#$%&'*+.|~]+$/;

function isValidHeaderName(name: string): boolean {
  return VALID_HEADER_NAME_CHARS.test(name);
}

const INVALID_HEADER_VALUE_CHARS = /[^\t\x20-\x7e\x80-\xff]/;

function isValidHeaderValue(value: string): boolean {
  return !INVALID_HEADER_VALUE_CHARS.test(value);
}

/**
 * Propagator for the ot-trace HTTP format from OpenTracing.
 */
export class OTTracePropagator implements TextMapPropagator {
  public inject(context: Context, carrier: unknown, setter: TextMapSetter) {
    const spanContext = trace.getSpan(context)?.spanContext();
    if (!spanContext || !isSpanContextValid(spanContext)) return;

    setter.set(carrier, OT_TRACE_ID_HEADER, spanContext.traceId.substring(16));
    setter.set(carrier, OT_SPAN_ID_HEADER, spanContext.spanId);
    setter.set(
      carrier,
      OT_SAMPLED_HEADER,
      (spanContext.traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED
        ? 'true'
        : 'false'
    );

    const baggage = propagation.getBaggage(context);
    if (!baggage) return;
    baggage.getAllEntries().forEach(([k, v]) => {
      if (!isValidHeaderName(k) || !isValidHeaderValue(v.value)) return;
      setter.set(carrier, `${OT_BAGGAGE_PREFIX}${k}`, v.value);
    });
  }

  public extract(
    context: Context,
    carrier: unknown,
    getter: TextMapGetter
  ): Context {
    let traceId = readHeader(carrier, getter, OT_TRACE_ID_HEADER);
    if (traceId.length === 16) traceId = `${PADDING}${traceId}`;
    const spanId = readHeader(carrier, getter, OT_SPAN_ID_HEADER);
    const sampled = readHeader(carrier, getter, OT_SAMPLED_HEADER);
    const traceFlags =
      sampled === 'true' ? TraceFlags.SAMPLED : TraceFlags.NONE;

    if (isValidTraceId(traceId) && isValidSpanId(spanId)) {
      context = trace.setSpan(
        context,
        trace.wrapSpanContext({
          traceId,
          spanId,
          isRemote: true,
          traceFlags,
        })
      );

      const existing = propagation.getBaggage(context);
      const entries: Record<string, { value: string }> = {};
      if (existing) {
        for (const [k, v] of existing.getAllEntries()) entries[k] = v;
      }

      // Bound the work on untrusted inbound headers: cap the entry count and
      // total size, and skip oversized entries. Collect entries first and build
      // the Baggage once, instead of copying the map on every setEntry call.
      let count = Object.keys(entries).length;
      let totalBytes = 0;
      const keys = getter.keys(carrier);
      for (let i = 0; i < keys.length && count < MAX_BAGGAGE_ENTRIES; i++) {
        const k = keys[i];
        if (!k.startsWith(OT_BAGGAGE_PREFIX)) continue;
        const value = readHeader(carrier, getter, k);
        const name = k.substring(OT_BAGGAGE_PREFIX.length);
        const entryBytes = name.length + value.length;
        if (entryBytes > MAX_BAGGAGE_ENTRY_BYTES) continue;
        if (totalBytes + entryBytes > MAX_BAGGAGE_TOTAL_BYTES) break;
        totalBytes += entryBytes;
        if (!(name in entries)) count++;
        entries[name] = { value };
      }

      if (Object.keys(entries).length > 0) {
        context = propagation.setBaggage(
          context,
          propagation.createBaggage(entries)
        );
      }
    }

    return context;
  }

  /**
   * Note: fields does not include baggage headers as they are dependent on
   * carrier instance. Attempting to reuse a carrier by clearing fields could
   * result in a memory leak.
   */
  public fields(): string[] {
    return FIELDS.slice();
  }
}

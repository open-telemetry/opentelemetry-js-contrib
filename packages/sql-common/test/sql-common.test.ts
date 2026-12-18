/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import {
  context,
  propagation,
  trace,
  SpanContext,
  TextMapPropagator,
  TraceFlags,
  INVALID_SPAN_CONTEXT,
  createTraceState,
} from '@opentelemetry/api';
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from '@opentelemetry/core';
import { addSqlCommenterComment } from '../src/index';

describe('addSqlCommenterComment', () => {
  beforeEach(() => {
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  });

  afterEach(() => {
    propagation.disable();
  });
  it('adds comment to a simple query', () => {
    const spanContext: SpanContext = {
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
    };

    const query = 'SELECT * from FOO;';
    assert.strictEqual(
      addSqlCommenterComment(trace.wrapSpanContext(spanContext), query),
      "SELECT * from FOO; /*traceparent='00-d4cda95b652f4a1592b449d5929fda1b-6e0c63257de34c92-01'*/"
    );
  });

  it('does not add a comment if query already has a comment', () => {
    const span = trace.wrapSpanContext({
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
    });

    const blockComment = 'SELECT * from FOO; /* Test comment */';
    assert.strictEqual(
      addSqlCommenterComment(span, blockComment),
      blockComment
    );

    const dashedComment = 'SELECT * from FOO; -- Test comment';
    assert.strictEqual(
      addSqlCommenterComment(span, dashedComment),
      dashedComment
    );
  });

  it('does not add a comment when a stray closing delimiter precedes a block comment', () => {
    const span = trace.wrapSpanContext({
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
    });

    // The `*/` inside the string literal comes before the real comment, so
    // searching for it from the start of the query finds the wrong one.
    const query = "SELECT '*/' as a /* Test comment */";
    assert.strictEqual(addSqlCommenterComment(span, query), query);
  });

  it('adds a comment when a block comment is never closed', () => {
    const span = trace.wrapSpanContext({
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
    });

    // An unterminated `/*` is not a complete comment, and that holds whether or
    // not a stray `*/` appears earlier in the query.
    assert.strictEqual(
      addSqlCommenterComment(span, "SELECT '*/' as a /* unterminated"),
      "SELECT '*/' as a /* unterminated /*traceparent='00-d4cda95b652f4a1592b449d5929fda1b-6e0c63257de34c92-01'*/"
    );
    assert.strictEqual(
      addSqlCommenterComment(span, 'SELECT 1 /* unterminated'),
      "SELECT 1 /* unterminated /*traceparent='00-d4cda95b652f4a1592b449d5929fda1b-6e0c63257de34c92-01'*/"
    );
  });

  it('does not add a comment to an empty query', () => {
    const spanContext: SpanContext = {
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
    };

    assert.strictEqual(
      addSqlCommenterComment(trace.wrapSpanContext(spanContext), ''),
      ''
    );
  });

  it('does not add a comment if span context is invalid', () => {
    const query = 'SELECT * from FOO;';
    assert.strictEqual(
      addSqlCommenterComment(
        trace.wrapSpanContext(INVALID_SPAN_CONTEXT),
        query
      ),
      query
    );
  });

  it('correctly also sets trace state', () => {
    const spanContext: SpanContext = {
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
      traceState: createTraceState('foo=bar,baz=qux'),
    };

    const query = 'SELECT * from FOO;';
    assert.strictEqual(
      addSqlCommenterComment(trace.wrapSpanContext(spanContext), query),
      "SELECT * from FOO; /*traceparent='00-d4cda95b652f4a1592b449d5929fda1b-6e0c63257de34c92-01',tracestate='foo%3Dbar%2Cbaz%3Dqux'*/"
    );
  });

  it('escapes special characters in values', () => {
    const spanContext: SpanContext = {
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
      traceState: createTraceState("foo='bar,baz='qux!()*',hack='DROP TABLE"),
    };

    const query = 'SELECT * from FOO;';
    assert.strictEqual(
      addSqlCommenterComment(trace.wrapSpanContext(spanContext), query),
      "SELECT * from FOO; /*traceparent='00-d4cda95b652f4a1592b449d5929fda1b-6e0c63257de34c92-01',tracestate='foo%3D%27bar%2Cbaz%3D%27qux%21%28%29%2A%27%2Chack%3D%27DROP%20TABLE'*/"
    );
  });

  it('uses a custom propagator when provided', () => {
    const span = trace.wrapSpanContext({
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
    });
    const customPropagator: TextMapPropagator = {
      inject: (_ctx, carrier, setter) => {
        setter.set(carrier, 'x-custom', 'svc');
      },
      extract: ctx => ctx,
      fields: () => ['x-custom'],
    };

    assert.strictEqual(
      addSqlCommenterComment(span, 'SELECT 1;', customPropagator),
      "SELECT 1; /*x-custom='svc'*/"
    );
  });

  it('encodes propagator keys and sorts serialized pairs', () => {
    const span = trace.wrapSpanContext({
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
    });
    const customPropagator: TextMapPropagator = {
      inject: (_ctx, carrier, setter) => {
        setter.set(carrier, 'service*/SELECT 2;--', 'val');
        setter.set(carrier, 'a-key', 'first');
      },
      extract: ctx => ctx,
      fields: () => ['service*/SELECT 2;--', 'a-key'],
    };

    assert.strictEqual(
      addSqlCommenterComment(span, 'SELECT 1;', customPropagator),
      "SELECT 1; /*a-key='first',service%2A%2FSELECT%202%3B--='val'*/"
    );
  });

  it('returns query unchanged when propagator.inject throws', () => {
    const span = trace.wrapSpanContext({
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
    });
    const throwingPropagator: TextMapPropagator = {
      inject: () => {
        throw new Error('inject failed');
      },
      extract: ctx => ctx,
      fields: () => [],
    };

    assert.strictEqual(
      addSqlCommenterComment(span, 'SELECT 1;', throwingPropagator),
      'SELECT 1;'
    );
  });

  it('injects from the active context including baggage', () => {
    let activeCtx = context.active();
    const syncContextManager = {
      active: () => activeCtx,
      with: <A extends unknown[], F extends (...args: A) => ReturnType<F>>(
        ctx: typeof activeCtx,
        fn: F,
        thisArg?: ThisParameterType<F>,
        ...args: A
      ): ReturnType<F> => {
        const prev = activeCtx;
        activeCtx = ctx;
        try {
          return fn.apply(thisArg, args);
        } finally {
          activeCtx = prev;
        }
      },
      bind: <T>(_ctx: typeof activeCtx, target: T): T => target,
      enable() {
        return this;
      },
      disable() {
        return this;
      },
    };
    context.setGlobalContextManager(syncContextManager);
    propagation.disable();
    propagation.setGlobalPropagator(
      new CompositePropagator({
        propagators: [
          new W3CTraceContextPropagator(),
          new W3CBaggagePropagator(),
        ],
      })
    );
    try {
      const span = trace.wrapSpanContext({
        traceId: 'd4cda95b652f4a1592b449d5929fda1b',
        spanId: '6e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      });
      const ctxWithBaggage = propagation.setBaggage(
        context.active(),
        propagation.createBaggage({ env: { value: 'prod' } })
      );

      const result = context.with(ctxWithBaggage, () =>
        addSqlCommenterComment(span, 'SELECT 1;')
      );
      assert.strictEqual(
        result,
        "SELECT 1; /*baggage='env%3Dprod',traceparent='00-d4cda95b652f4a1592b449d5929fda1b-6e0c63257de34c92-01'*/"
      );
    } finally {
      context.disable();
    }
  });

  it('returns query unchanged when no global or custom propagator is configured', () => {
    propagation.disable();
    const span = trace.wrapSpanContext({
      traceId: 'd4cda95b652f4a1592b449d5929fda1b',
      spanId: '6e0c63257de34c92',
      traceFlags: TraceFlags.SAMPLED,
    });
    assert.strictEqual(addSqlCommenterComment(span, 'SELECT 1;'), 'SELECT 1;');
  });
});

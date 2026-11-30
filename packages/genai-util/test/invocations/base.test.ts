/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import {
  SpanKind,
  SpanStatusCode,
  context,
  trace,
  type Attributes,
  type DiagLogger,
  type HrTime,
  type Span,
  type TimeInput,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  hrTimeToMicroseconds,
  hrTimeToMilliseconds,
} from '@opentelemetry/core';
import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { TelemetryHandler } from '../../src/handler';
import {
  BaseInvocation,
  type BaseInvocationOptions,
} from '../../src/invocations/base';
import type { InvocationError } from '../../src/types';
import {
  ATTR_GEN_AI_TOKEN_MODALITY,
  GEN_AI_TOKEN_MODALITY_VALUE_TEXT,
  GEN_AI_TOKEN_MODALITY_VALUE_IMAGE,
  GEN_AI_TOKEN_MODALITY_VALUE_AUDIO,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_OPERATION_DURATION,
} from '../../src/semconv';
import {
  createTestTelemetryContext,
  type TestTelemetryContext,
} from '../helpers/test-setup';

describe('BaseInvocation', () => {
  let ctx: TestTelemetryContext;
  let handler: TelemetryHandler;
  const contextManager = new AsyncLocalStorageContextManager();

  before(() => {
    context.setGlobalContextManager(contextManager.enable());
  });

  after(() => {
    context.disable();
  });

  beforeEach(() => {
    ctx = createTestTelemetryContext();
    handler = new TelemetryHandler({
      instrumentationName: '@opentelemetry/instrumentation-test-genai',
      instrumentationVersion: '9.9.9',
      tracerProvider: ctx.tracerProvider,
      meterProvider: ctx.meterProvider,
    });
  });

  afterEach(async () => {
    await ctx.shutdown();
  });

  class CustomInvocation extends BaseInvocation {
    constructor(
      spanName: string,
      handler: TelemetryHandler,
      options: Partial<BaseInvocationOptions> = {}
    ) {
      super(spanName, handler, {
        ...options,
        kind: options.kind ?? SpanKind.CLIENT,
      });
    }

    /** Test-only accessor: the production class deliberately does not expose its span. */
    public getSpan(): Span {
      return this._span;
    }

    public recordMetricsCalls: Array<{
      durationSec: number;
      errorType?: string;
      metricAttributes: Attributes;
    }> = [];
    public emitContentEventCalls: Array<{ endTime?: HrTime }> = [];
    public onInvocationEndCalls: Array<{
      endTime: HrTime;
      errorType?: string;
    }> = [];
    /** Order in which the completion hooks ran, for the ordering assertions below. */
    public hookOrder: string[] = [];

    protected override _recordMetrics(
      durationSec: number,
      errorType?: string
    ): void {
      this.hookOrder.push('_recordMetrics');
      // Snapshot the attributes as they stand when metrics are recorded.
      this.recordMetricsCalls.push({
        durationSec,
        errorType,
        metricAttributes: { ...this._metricAttributes },
      });
    }

    protected override _getSemconvMetricAttributes(): Attributes {
      this.hookOrder.push('_getSemconvMetricAttributes');
      return {};
    }

    protected override _emitContentEvent(endTime?: HrTime): void {
      this.hookOrder.push('_emitContentEvent');
      this.emitContentEventCalls.push({ endTime });
    }

    protected override _onInvocationEnd(
      endTime: HrTime,
      errorType?: string
    ): void {
      this.hookOrder.push('_onInvocationEnd');
      this.onInvocationEndCalls.push({ endTime, errorType });
    }
  }

  it('should start the span on construction with the given name, kind and attributes', () => {
    const inv = new CustomInvocation('custom-span', handler, {
      kind: SpanKind.INTERNAL,
      attributes: { 'gen_ai.operation.name': 'chat' },
    });

    // The span is started, but not ended, by the constructor.
    assert.strictEqual(inv.isEnded(), false);
    assert.ok(inv.getSpan().isRecording());
    assert.strictEqual(ctx.memoryExporter.getFinishedSpans().length, 0);

    inv.stop();

    const [span] = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(span.name, 'custom-span');
    assert.strictEqual(span.kind, SpanKind.INTERNAL);
    assert.strictEqual(span.attributes['gen_ai.operation.name'], 'chat');
    assert.strictEqual(inv.isEnded(), true);
  });

  it('exposes callback parentage even without a registered context manager', () => {
    context.disable();
    try {
      const parent = new CustomInvocation('parent', handler);
      const child = new CustomInvocation('child', handler, {
        context: parent.getContext(),
      });
      assert.strictEqual(trace.getSpan(parent.getContext()), parent.getSpan());
      assert.strictEqual(trace.getSpan(context.active()), undefined);
      child.stop();
      parent.stop();
      const [childSpan, parentSpan] = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(
        childSpan.parentSpanContext?.spanId,
        parentSpan.spanContext().spanId
      );
    } finally {
      context.setGlobalContextManager(contextManager.enable());
    }
  });

  it('should use the span kind supplied by the concrete invocation', () => {
    new CustomInvocation('subclass-kind-span', handler).stop();

    const [span] = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(span.kind, SpanKind.CLIENT);
  });

  it('should complete normally when the subclass overrides no optional extension point', () => {
    // _recordMetrics is required, but a subclass may implement it as a no-op;
    // _emitContentEvent is optional and defaults to a no-op.
    class MinimalInvocation extends BaseInvocation {
      protected override _recordMetrics(): void {}
      protected override _getSemconvMetricAttributes(): Attributes {
        return {};
      }
    }

    const inv = new MinimalInvocation('minimal-span', handler, {
      kind: SpanKind.CLIENT,
    });
    inv.stop();

    const [span] = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(span.name, 'minimal-span');
    assert.strictEqual(span.status.code, SpanStatusCode.UNSET);
    assert.strictEqual(inv.isEnded(), true);
  });

  it('should manage lifecycle and attributes correctly on stop', () => {
    const inv = new CustomInvocation('custom-span', handler);

    inv.setAttribute('custom.attr', 'value1');
    inv.setAttributes({ 'custom.attr2': 'value2' });

    inv.stop();
    // Double stop should be a no-op
    inv.stop();

    // Verify the extension points ran exactly once with correct parameters
    assert.strictEqual(inv.recordMetricsCalls.length, 1);
    assert.strictEqual(typeof inv.recordMetricsCalls[0].durationSec, 'number');
    assert.ok(inv.recordMetricsCalls[0].durationSec >= 0);
    assert.strictEqual(inv.recordMetricsCalls[0].errorType, undefined);

    assert.strictEqual(inv.emitContentEventCalls.length, 1);
    assert.ok(Array.isArray(inv.emitContentEventCalls[0].endTime));
    assert.strictEqual(inv.emitContentEventCalls[0].endTime?.length, 2);

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].status.code, SpanStatusCode.UNSET);
    assert.strictEqual(spans[0].attributes['custom.attr'], 'value1');
    assert.strictEqual(spans[0].attributes['custom.attr2'], 'value2');
  });

  it('should handle fail lifecycle with error and double fail protection', () => {
    const inv = new CustomInvocation('custom-fail-span', handler);

    inv.fail({ statusDescription: 'Test failure', errorType: 'Error' });
    // Double fail should be a no-op
    inv.fail({
      statusDescription: 'Failure Type #2',
      errorType: 'Error',
    });

    // Verify the extension points ran exactly once with error and duration
    assert.strictEqual(inv.recordMetricsCalls.length, 1);
    assert.strictEqual(inv.recordMetricsCalls[0].errorType, 'Error');
    assert.strictEqual(typeof inv.recordMetricsCalls[0].durationSec, 'number');
    assert.ok(inv.recordMetricsCalls[0].durationSec >= 0);

    assert.strictEqual(inv.emitContentEventCalls.length, 1);
    assert.ok(Array.isArray(inv.emitContentEventCalls[0].endTime));
    assert.strictEqual(inv.emitContentEventCalls[0].endTime?.length, 2);

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
    assert.strictEqual(spans[0].status.message, 'Test failure');
    assert.strictEqual(spans[0].attributes[ATTR_ERROR_TYPE], 'Error');
    assert.strictEqual(spans[0].events.length, 0);
  });

  it('should handle custom explicit endTime array and errors without errorType', () => {
    const inv = new CustomInvocation('custom-endtime-span', handler);

    const customEndTime: HrTime = [1000, 500000000];
    inv.fail({ statusDescription: 'String error message' }, customEndTime);

    assert.strictEqual(inv.recordMetricsCalls.length, 1);
    assert.strictEqual(inv.recordMetricsCalls[0].errorType, '_OTHER');

    assert.strictEqual(inv.emitContentEventCalls.length, 1);
    assert.deepStrictEqual(inv.emitContentEventCalls[0].endTime, customEndTime);

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
    assert.strictEqual(spans[0].status.message, 'String error message');
    assert.strictEqual(spans[0].attributes[ATTR_ERROR_TYPE], '_OTHER');
    assert.strictEqual(spans[0].events.length, 0);
  });

  it('should support explicit errorType without statusDescription', () => {
    const inv = new CustomInvocation('explicit-error-type-span', handler);

    inv.fail({
      errorType: 'rate_limit_exceeded',
    });

    assert.strictEqual(
      inv.recordMetricsCalls[0].errorType,
      'rate_limit_exceeded'
    );
    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(
      spans[0].attributes[ATTR_ERROR_TYPE],
      'rate_limit_exceeded'
    );
    assert.strictEqual(spans[0].status.message, undefined);
    assert.strictEqual(spans[0].events.length, 0);
  });

  it('should support both explicit errorType and statusDescription', () => {
    const inv = new CustomInvocation('explicit-both-span', handler);

    inv.fail({
      statusDescription: 'Rate limit hit',
      errorType: 'rate_limit_exceeded',
    });

    assert.strictEqual(
      inv.recordMetricsCalls[0].errorType,
      'rate_limit_exceeded'
    );
    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(
      spans[0].attributes[ATTR_ERROR_TYPE],
      'rate_limit_exceeded'
    );
    assert.strictEqual(spans[0].status.message, 'Rate limit hit');
    assert.strictEqual(spans[0].events.length, 0);
  });

  it('should derive errorType from exception in InvocationError when errorType is omitted', () => {
    const inv = new CustomInvocation('exception-in-obj-span', handler);
    inv.fail({ exception: new TypeError('Invalid parameter') });

    assert.strictEqual(inv.recordMetricsCalls.length, 1);
    assert.strictEqual(inv.recordMetricsCalls[0].errorType, 'TypeError');

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
    assert.strictEqual(spans[0].status.message, undefined);
    assert.strictEqual(spans[0].attributes[ATTR_ERROR_TYPE], 'TypeError');
    assert.strictEqual(spans[0].events.length, 0);
  });

  it('should record an exception event at endTime when recordException is true', () => {
    const inv = new CustomInvocation('exception-event-span', handler);
    const endTime = [1700000000, 123456000] as [number, number];
    inv.fail(
      {
        exception: new TypeError('Invalid parameter'),
        recordException: true,
      },
      endTime
    );

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].events.length, 1);
    assert.strictEqual(spans[0].events[0].name, 'exception');
    assert.deepStrictEqual(spans[0].events[0].time, endTime);
    assert.strictEqual(
      spans[0].events[0].attributes?.['exception.type'],
      'TypeError'
    );
    assert.strictEqual(
      spans[0].events[0].attributes?.['exception.message'],
      'Invalid parameter'
    );
  });

  it('should still record metrics when recordException throws', () => {
    const inv = new CustomInvocation('throwing-exception-span', handler);
    const badError = new Error('boom');
    Object.defineProperty(badError, 'stack', {
      get() {
        throw new Error('stack getter exploded');
      },
    });

    inv.fail({ exception: badError, recordException: true });

    assert.strictEqual(inv.recordMetricsCalls.length, 1);
    assert.strictEqual(inv.recordMetricsCalls[0].errorType, 'Error');
    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
    assert.strictEqual(spans[0].attributes[ATTR_ERROR_TYPE], 'Error');
  });

  it('should prioritize explicit errorType over exception in InvocationError', () => {
    const inv = new CustomInvocation('error-type-precedence-span', handler);
    inv.fail({
      exception: new TypeError('Invalid parameter'),
      errorType: 'custom_validation_error',
    });

    assert.strictEqual(inv.recordMetricsCalls.length, 1);
    assert.strictEqual(
      inv.recordMetricsCalls[0].errorType,
      'custom_validation_error'
    );

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
    assert.strictEqual(spans[0].status.message, undefined);
    assert.strictEqual(
      spans[0].attributes[ATTR_ERROR_TYPE],
      'custom_validation_error'
    );
  });

  it('should support exception with statusDescription in InvocationError', () => {
    const inv = new CustomInvocation('exception-with-desc-span', handler);
    inv.fail({
      exception: new Error('Underlying message'),
      statusDescription: 'Predictable error description',
    });

    assert.strictEqual(inv.recordMetricsCalls.length, 1);
    assert.strictEqual(inv.recordMetricsCalls[0].errorType, 'Error');

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
    assert.strictEqual(
      spans[0].status.message,
      'Predictable error description'
    );
    assert.strictEqual(spans[0].attributes[ATTR_ERROR_TYPE], 'Error');
  });

  it('should fall back to _OTHER when InvocationError has neither errorType nor exception', () => {
    const inv = new CustomInvocation('empty-err-span', handler);
    inv.fail({});

    assert.strictEqual(inv.recordMetricsCalls.length, 1);
    assert.strictEqual(inv.recordMetricsCalls[0].errorType, '_OTHER');

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
    assert.strictEqual(spans[0].status.message, undefined);
    assert.strictEqual(spans[0].attributes[ATTR_ERROR_TYPE], '_OTHER');
  });

  it('should accept Date and number TimeInput for startTime and endTime', () => {
    const startDate = new Date(1700000000000);
    const endDate = new Date(1700000005000);
    const inv = new CustomInvocation('date-time-span', handler, {
      startTime: startDate,
    });

    inv.stop(endDate);

    assert.strictEqual(inv.recordMetricsCalls.length, 1);
    assert.strictEqual(inv.recordMetricsCalls[0].durationSec, 5);

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].status.code, SpanStatusCode.UNSET);
    assert.strictEqual(
      hrTimeToMilliseconds(spans[0].startTime),
      startDate.getTime()
    );
    assert.strictEqual(
      hrTimeToMilliseconds(spans[0].endTime),
      endDate.getTime()
    );
  });

  it('should export span with endTime after startTime and non-zero positive duration', async () => {
    const inv = new CustomInvocation('timing-span', handler);

    // Wait a brief moment to ensure a measurable elapsed duration
    await new Promise(resolve => setTimeout(resolve, 10));
    inv.stop();

    const [finishedSpan] = ctx.memoryExporter.getFinishedSpans();
    assert.ok(finishedSpan);

    const startMs = hrTimeToMilliseconds(finishedSpan.startTime);
    const endMs = hrTimeToMilliseconds(finishedSpan.endTime);
    const durationMs = hrTimeToMilliseconds(finishedSpan.duration);

    // End time must be at or after start time and anchored in modern Unix epoch (not year 1970)
    assert.ok(
      startMs > 1_000_000_000_000,
      `Expected startMs (${startMs}) to be modern epoch timestamp`
    );
    assert.ok(
      endMs >= startMs,
      `Expected endMs (${endMs}) to be >= startMs (${startMs})`
    );
    assert.ok(
      hrTimeToMicroseconds(finishedSpan.startTime) <=
        hrTimeToMicroseconds(finishedSpan.endTime)
    );
    assert.ok(durationMs > 0, `Expected durationMs (${durationMs}) to be > 0`);
  });

  describe('_onInvocationEnd', () => {
    it('should run before the metrics and content hooks', () => {
      const inv = new CustomInvocation('hook-order-span', handler);

      inv.stop();

      // `_onInvocationEnd` writes span attributes, so it deliberately runs first: a
      // throwing `_recordMetrics` must not be able to strip data off the span.
      assert.deepStrictEqual(inv.hookOrder, [
        '_onInvocationEnd',
        '_recordMetrics',
        '_emitContentEvent',
      ]);
    });

    it('should receive the end time and no error type on stop', () => {
      const endTime: HrTime = [1000, 500000000];
      const inv = new CustomInvocation('hook-stop-span', handler);

      inv.stop(endTime);

      assert.strictEqual(inv.onInvocationEndCalls.length, 1);
      assert.deepStrictEqual(inv.onInvocationEndCalls[0].endTime, endTime);
      assert.strictEqual(inv.onInvocationEndCalls[0].errorType, undefined);
    });

    it('should receive the resolved error type on fail', () => {
      const inv = new CustomInvocation('hook-fail-span', handler);

      inv.fail({ statusDescription: 'boom', errorType: 'Error' });

      assert.strictEqual(inv.onInvocationEndCalls.length, 1);
      assert.strictEqual(inv.onInvocationEndCalls[0].errorType, 'Error');
      // The same value the base class puts on the span, so subclasses never have to
      // re-derive it.
      const [span] = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(span.attributes[ATTR_ERROR_TYPE], 'Error');
    });

    it('should run exactly once even when the invocation is completed twice', () => {
      const inv = new CustomInvocation('hook-once-span', handler);

      inv.stop();
      inv.stop();
      inv.fail({ statusDescription: 'too late', errorType: 'Error' });

      assert.strictEqual(inv.onInvocationEndCalls.length, 1);
    });
  });

  describe('shouldCaptureContent', () => {
    it('should be false when the handler captures nothing', () => {
      const inv = new CustomInvocation('no-capture-span', handler);

      assert.strictEqual(inv.shouldCaptureContent(), false);

      inv.stop();
    });

    it('should be true when the handler enables content capture', () => {
      const capturingHandler = new TelemetryHandler({
        instrumentationName: '@opentelemetry/instrumentation-test-genai',
        instrumentationVersion: '9.9.9',
        tracerProvider: ctx.tracerProvider,
        meterProvider: ctx.meterProvider,
        contentCaptureMode: 'span_only',
      });
      const inv = new CustomInvocation('capture-span', capturingHandler);

      assert.strictEqual(inv.shouldCaptureContent(), true);

      inv.stop();
    });
  });

  describe('metric attributes', () => {
    it('should keep span attributes and metric attributes in separate bags', () => {
      const inv = new CustomInvocation('split-attrs-span', handler, {
        attributes: { 'gen_ai.operation.name': 'chat' },
        metricAttributes: { 'gen_ai.provider.name': 'openai' },
      });

      inv.setAttribute('custom.span.attr', 'span-value');
      inv.setMetricAttribute('custom.metric.attr', 'metric-value');
      inv.stop();

      // Metric attributes must not leak onto the span.
      const [span] = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(span.attributes['gen_ai.operation.name'], 'chat');
      assert.strictEqual(span.attributes['custom.span.attr'], 'span-value');
      assert.strictEqual(span.attributes['gen_ai.provider.name'], undefined);
      assert.strictEqual(span.attributes['custom.metric.attr'], undefined);

      // Span attributes, which may be high cardinality, must not leak onto metrics.
      assert.strictEqual(inv.recordMetricsCalls.length, 1);
      assert.deepStrictEqual(inv.recordMetricsCalls[0].metricAttributes, {
        'gen_ai.provider.name': 'openai',
        'custom.metric.attr': 'metric-value',
      });
    });

    it('should support setMetricAttributes and let later values win', () => {
      const inv = new CustomInvocation('merge-metric-attrs-span', handler, {
        metricAttributes: { 'gen_ai.provider.name': 'openai', keep: 'me' },
      });

      inv.setMetricAttributes({
        'gen_ai.provider.name': 'azure.ai.openai',
        'gen_ai.request.model': 'gpt-4',
      });
      inv.stop();

      assert.deepStrictEqual(inv.recordMetricsCalls[0].metricAttributes, {
        'gen_ai.provider.name': 'azure.ai.openai',
        'gen_ai.request.model': 'gpt-4',
        keep: 'me',
      });
    });

    it('should not mutate the caller-supplied metricAttributes option object', () => {
      const callerAttributes: Attributes = { 'gen_ai.provider.name': 'openai' };
      const inv = new CustomInvocation('no-mutation-span', handler, {
        metricAttributes: callerAttributes,
      });

      inv.setMetricAttribute('added.later', 'value');
      inv.fail({ statusDescription: 'boom', errorType: 'Error' });

      assert.deepStrictEqual(callerAttributes, {
        'gen_ai.provider.name': 'openai',
      });
    });

    it('should pass error.type to _recordMetrics instead of merging it into the metric attributes', () => {
      const inv = new CustomInvocation('metric-error-type-span', handler, {
        metricAttributes: { 'gen_ai.provider.name': 'openai' },
      });

      inv.fail({
        statusDescription: 'Test failure',
        errorType: 'Error',
      });

      // The conventions define `error.type` on some metrics only, so it must not be in
      // the shared bag: a subclass that spreads the bag into every measurement would
      // otherwise report the dimension on metrics that do not declare it.
      assert.deepStrictEqual(inv.recordMetricsCalls[0].metricAttributes, {
        'gen_ai.provider.name': 'openai',
      });
      // It is resolved once by the base class and handed to the subclass, which decides
      // where it belongs.
      assert.strictEqual(inv.recordMetricsCalls[0].errorType, 'Error');

      // The span, unlike the metrics, always carries it.
      const [span] = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(span.attributes[ATTR_ERROR_TYPE], 'Error');
    });

    it('should let caller metric attributes override the semantic convention dimensions of subclasses', async () => {
      class MetricRecordingInvocation extends BaseInvocation {
        private _responseModel?: string;

        constructor(
          handlerArg: TelemetryHandler,
          options: Partial<BaseInvocationOptions> = {}
        ) {
          super('metric-recording-span', handlerArg, {
            kind: SpanKind.CLIENT,
            metricAttributes: options.metricAttributes,
          });
        }

        public setResponseModel(model: string): void {
          this._responseModel = model;
        }

        protected override _getSemconvMetricAttributes(): Attributes {
          const attrs: Attributes = {
            'gen_ai.operation.name': 'chat',
            'gen_ai.request.model': 'default-model',
          };
          if (this._responseModel) {
            attrs['gen_ai.response.model'] = this._responseModel;
          }
          return attrs;
        }

        protected override _recordMetrics(
          durationSec: number,
          errorType?: string
        ): void {
          const metricAttrs = this._getMetricAttributes(errorType);
          this._handler.recordOperationDuration(
            durationSec,
            metricAttrs,
            this._context
          );
          this._handler.recordInferenceTokenUsage(
            {
              inputTokenCount: 15,
              outputTokenCount: 8,
              tokenUsageByModality: {
                inputTokens: { text: 10, image: 5 },
                outputTokens: { text: 5, audio: 3 },
              },
            },
            metricAttrs,
            this._context
          );
        }
      }

      const inv = new MetricRecordingInvocation(handler, {
        metricAttributes: {
          'gen_ai.request.model': 'gpt-4',
          [ATTR_ERROR_TYPE]: 'caller-value',
        },
      });
      inv.setResponseModel('gpt-4-0613');
      // Overrides a dimension the subclass only learns after the invocation starts.
      inv.setMetricAttribute('gen_ai.response.model', 'gpt-4-normalized');
      inv.fail({ statusDescription: 'boom', errorType: 'RangeError' });

      const expectedAttributes = {
        'gen_ai.operation.name': 'chat',
        'gen_ai.request.model': 'gpt-4',
        'gen_ai.response.model': 'gpt-4-normalized',
        // `error.type` always reflects the resolved failure.
        [ATTR_ERROR_TYPE]: 'RangeError',
      };

      const metrics = (
        await ctx.metricReader.collect()
      ).resourceMetrics.scopeMetrics.flatMap(sm => sm.metrics);

      const duration = metrics.find(
        m => m.descriptor.name === METRIC_GEN_AI_CLIENT_OPERATION_DURATION
      );
      assert.ok(duration);
      assert.strictEqual(duration.dataPoints.length, 1);
      assert.deepStrictEqual(duration.dataPoints[0].attributes, {
        ...expectedAttributes,
      });

      // The per-measurement token modality must not leak back onto the other
      // measurements, including the token histograms recorded after a counter.
      const attributesOf = (name: string) =>
        metrics
          .find(m => m.descriptor.name === name)
          ?.dataPoints.map(dp => dp.attributes);
      for (const name of [
        METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS,
        METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS,
      ]) {
        assert.deepStrictEqual(attributesOf(name), [expectedAttributes], name);
      }
      // order of array matters - it is deterministic
      const withModality = (modality: string): Attributes => ({
        ...expectedAttributes,
        [ATTR_GEN_AI_TOKEN_MODALITY]: modality,
      });
      assert.deepStrictEqual(
        attributesOf(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS),
        [
          withModality(GEN_AI_TOKEN_MODALITY_VALUE_TEXT),
          withModality(GEN_AI_TOKEN_MODALITY_VALUE_IMAGE),
        ],
        METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS
      );
      assert.deepStrictEqual(
        attributesOf(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS),
        [
          withModality(GEN_AI_TOKEN_MODALITY_VALUE_TEXT),
          withModality(GEN_AI_TOKEN_MODALITY_VALUE_AUDIO),
        ],
        METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS
      );
    });
  });

  describe('context management', () => {
    it('should parent the invocation span to the active span by default', () => {
      const tracer = ctx.tracerProvider.getTracer('test-tracer');
      const parentSpan = tracer.startSpan('parent-span');

      context.with(trace.setSpan(context.active(), parentSpan), () => {
        new CustomInvocation('child-invocation', handler).stop();
      });
      parentSpan.end();

      const child = ctx.memoryExporter
        .getFinishedSpans()
        .find(s => s.name === 'child-invocation');
      assert.ok(child);
      assert.strictEqual(
        child.parentSpanContext?.spanId,
        parentSpan.spanContext().spanId
      );
      assert.strictEqual(
        child.spanContext().traceId,
        parentSpan.spanContext().traceId
      );
    });

    it('should parent the invocation span to an explicit parentContext', () => {
      const tracer = ctx.tracerProvider.getTracer('test-tracer');
      const parentSpan = tracer.startSpan('explicit-parent-span');
      const parentContext = trace.setSpan(context.active(), parentSpan);

      new CustomInvocation('explicit-child-invocation', handler, {
        context: parentContext,
      }).stop();
      parentSpan.end();

      const child = ctx.memoryExporter
        .getFinishedSpans()
        .find(s => s.name === 'explicit-child-invocation');
      assert.ok(child);
      assert.strictEqual(
        child.parentSpanContext?.spanId,
        parentSpan.spanContext().spanId
      );
    });

    it('withContext() should not leak the invocation context to the caller', () => {
      const inv = new CustomInvocation('scoped-span', handler);

      inv.withContext(invocation => {
        assert.strictEqual(invocation, inv);
        assert.strictEqual(trace.getSpan(context.active()), inv.getSpan());
      });

      assert.strictEqual(
        trace.getSpan(context.active()),
        undefined,
        'the invocation context must not leak outside of withContext()'
      );

      inv.stop();
    });

    it('withContext() should keep the context active across awaits in an async callback', async () => {
      const inv = new CustomInvocation('async-context-span', handler);

      const result = await inv.withContext(async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        // The context survives the await point inside the callback.
        assert.strictEqual(trace.getSpan(context.active()), inv.getSpan());
        ctx.tracerProvider
          .getTracer('test-tracer')
          .startSpan('after-await')
          .end();
        return 42;
      });

      assert.strictEqual(result, 42);
      // The invocation is still open: the caller decides when it ends.
      assert.strictEqual(inv.isEnded(), false);
      assert.strictEqual(
        trace.getSpan(context.active()),
        undefined,
        'code after the awaited callback runs outside the invocation context'
      );

      inv.stop();

      const child = ctx.memoryExporter
        .getFinishedSpans()
        .find(s => s.name === 'after-await');
      assert.ok(child);
      assert.strictEqual(
        child.parentSpanContext?.spanId,
        inv.getSpan().spanContext().spanId
      );
    });

    it('should automatically nest invocations created inside withContext()', async () => {
      const outer = new CustomInvocation('outer-invocation', handler);

      await outer.withContext(async () => {
        const inner = new CustomInvocation('inner-invocation', handler);
        await new Promise(resolve => setTimeout(resolve, 1));
        inner.stop();
      });
      outer.stop();

      const spans = ctx.memoryExporter.getFinishedSpans();
      const innerSpan = spans.find(s => s.name === 'inner-invocation');
      const outerSpan = spans.find(s => s.name === 'outer-invocation');
      assert.ok(innerSpan);
      assert.ok(outerSpan);
      assert.strictEqual(
        innerSpan.parentSpanContext?.spanId,
        outerSpan.spanContext().spanId
      );
      // Inner invocations must end before their parent.
      assert.ok(
        hrTimeToMicroseconds(innerSpan.endTime) <=
          hrTimeToMicroseconds(outerSpan.endTime)
      );
    });

    it('withContext() should activate the context without ending the invocation', () => {
      const inv = new CustomInvocation('with-context-span', handler);

      const result = inv.withContext(invocation => {
        assert.strictEqual(invocation, inv);
        ctx.tracerProvider
          .getTracer('test-tracer')
          .startSpan('deferred-child')
          .end();
        return 'still open';
      });

      assert.strictEqual(result, 'still open');
      assert.strictEqual(inv.isEnded(), false);
      assert.strictEqual(
        ctx.memoryExporter.getFinishedSpans().length,
        1,
        'only the child span should have ended'
      );

      inv.stop();

      const spans = ctx.memoryExporter.getFinishedSpans();
      const child = spans.find(s => s.name === 'deferred-child');
      assert.ok(child);
      assert.strictEqual(
        child.parentSpanContext?.spanId,
        inv.getSpan().spanContext().spanId
      );
      assert.strictEqual(spans.length, 2);
    });
  });

  describe('completion path resilience', () => {
    /** Collects everything reported through `DiagLogger.error`. */
    function createRecordingDiag(): {
      logger: DiagLogger;
      errors: Array<{ message: string; args: unknown[] }>;
    } {
      const errors: Array<{ message: string; args: unknown[] }> = [];
      const noop = () => {};
      return {
        errors,
        logger: {
          verbose: noop,
          debug: noop,
          info: noop,
          warn: noop,
          error: (message: string, ...args: unknown[]) => {
            errors.push({ message, args });
          },
        },
      };
    }

    function createHandlerWithDiag(logger: DiagLogger): TelemetryHandler {
      return new TelemetryHandler({
        instrumentationName: '@opentelemetry/instrumentation-test-genai',
        instrumentationVersion: '9.9.9',
        tracerProvider: ctx.tracerProvider,
        meterProvider: ctx.meterProvider,
        diag: logger,
      });
    }

    /** Subclass whose extension points throw, standing in for a buggy instrumentation. */
    class HookFailureInvocation extends BaseInvocation {
      public static readonly METRICS_ERROR = new Error('metrics hook exploded');
      public static readonly CONTENT_ERROR = new Error('content hook exploded');
      public static readonly INVOCATION_END_ERROR = new Error(
        'invocation end hook exploded'
      );

      public emitContentEventCalled = false;
      public recordMetricsCalled = false;

      constructor(
        spanName: string,
        handlerArg: TelemetryHandler,
        private readonly _failIn: 'metrics' | 'content' | 'invocation-end'
      ) {
        super(spanName, handlerArg, { kind: SpanKind.CLIENT });
      }

      protected override _recordMetrics(): void {
        this.recordMetricsCalled = true;
        if (this._failIn === 'metrics') {
          throw HookFailureInvocation.METRICS_ERROR;
        }
      }

      protected override _emitContentEvent(): void {
        this.emitContentEventCalled = true;
        if (this._failIn === 'content') {
          throw HookFailureInvocation.CONTENT_ERROR;
        }
      }

      protected override _getSemconvMetricAttributes(): Attributes {
        return {};
      }

      protected override _onInvocationEnd(): void {
        if (this._failIn === 'invocation-end') {
          throw HookFailureInvocation.INVOCATION_END_ERROR;
        }
      }
    }

    it('should end the span and report the bug when _recordMetrics throws on stop', () => {
      const { logger, errors } = createRecordingDiag();
      const inv = new HookFailureInvocation(
        'metrics-throw-stop-span',
        createHandlerWithDiag(logger),
        'metrics'
      );

      // A broken hook must not surface as an exception in the instrumented application.
      assert.doesNotThrow(() => inv.stop());

      const spans = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].name, 'metrics-throw-stop-span');
      assert.strictEqual(spans[0].status.code, SpanStatusCode.UNSET);
      assert.strictEqual(inv.isEnded(), true);

      assert.strictEqual(errors.length, 1);
      assert.strictEqual(
        errors[0].args[0],
        HookFailureInvocation.METRICS_ERROR
      );
    });

    it('should keep the span error status when _recordMetrics throws on fail', () => {
      const { logger, errors } = createRecordingDiag();
      const inv = new HookFailureInvocation(
        'metrics-throw-fail-span',
        createHandlerWithDiag(logger),
        'metrics'
      );

      assert.doesNotThrow(() =>
        inv.fail({
          statusDescription: 'upstream failure',
          errorType: 'RangeError',
        })
      );

      // The span's error state is recorded before the hooks run, so a hook that throws
      // cannot downgrade a failed invocation to a span without an error status.
      const spans = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
      assert.strictEqual(spans[0].status.message, 'upstream failure');
      assert.strictEqual(spans[0].attributes[ATTR_ERROR_TYPE], 'RangeError');
      assert.strictEqual(errors.length, 1);
    });

    it('should end the span when _emitContentEvent throws', () => {
      const { logger, errors } = createRecordingDiag();
      const inv = new HookFailureInvocation(
        'content-throw-span',
        createHandlerWithDiag(logger),
        'content'
      );

      assert.doesNotThrow(() => inv.stop());

      assert.strictEqual(inv.emitContentEventCalled, true);
      const spans = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].name, 'content-throw-span');
      assert.strictEqual(errors.length, 1);
      assert.strictEqual(
        errors[0].args[0],
        HookFailureInvocation.CONTENT_ERROR
      );
    });

    it('should end the span and report the bug when _onInvocationEnd throws', () => {
      const { logger, errors } = createRecordingDiag();
      const inv = new HookFailureInvocation(
        'invocation-end-throw-span',
        createHandlerWithDiag(logger),
        'invocation-end'
      );

      assert.doesNotThrow(() => inv.stop());

      const spans = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].name, 'invocation-end-throw-span');
      assert.strictEqual(inv.isEnded(), true);

      assert.strictEqual(errors.length, 1);
      assert.strictEqual(
        errors[0].args[0],
        HookFailureInvocation.INVOCATION_END_ERROR
      );

      // The hook runs first, so the later hooks are skipped. Telemetry is best-effort:
      // losing the metrics is acceptable, leaking an unfinished span is not.
      assert.strictEqual(inv.recordMetricsCalled, false);
      assert.strictEqual(inv.emitContentEventCalled, false);
    });

    it('should keep the span error status when _onInvocationEnd throws on fail', () => {
      const { logger } = createRecordingDiag();
      const inv = new HookFailureInvocation(
        'invocation-end-throw-fail-span',
        createHandlerWithDiag(logger),
        'invocation-end'
      );

      assert.doesNotThrow(() =>
        inv.fail({
          statusDescription: 'upstream failure',
          errorType: 'RangeError',
        })
      );

      const spans = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
      assert.strictEqual(spans[0].status.message, 'upstream failure');
      assert.strictEqual(spans[0].attributes[ATTR_ERROR_TYPE], 'RangeError');
    });

    it('should end the span when the thrown value cannot be stringified', () => {
      const { logger, errors } = createRecordingDiag();
      const inv = new CustomInvocation(
        'unstringifiable-error-span',
        createHandlerWithDiag(logger)
      );

      // If an InvocationError throws during property access, the failure is caught
      // and logged to diagnostics, while still ending the span.
      const hostileError = {
        get statusDescription(): string {
          throw new Error('Hostile getter error');
        },
      } as unknown as InvocationError;
      assert.doesNotThrow(() => inv.fail(hostileError));

      // The span is still ended and the caller is still shielded, but the failure is
      // only visible in the diagnostics: the status and the metrics are lost because
      // the description is derived before either is recorded.
      const spans = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].status.code, SpanStatusCode.UNSET);
      assert.strictEqual(inv.recordMetricsCalls.length, 0);
      assert.strictEqual(errors.length, 1);
    });

    it('should not consume the invocation when the end time is invalid', () => {
      const inv = new CustomInvocation('invalid-endtime-span', handler);

      // An unusable `TimeInput` is a caller bug, so it is surfaced rather than swallowed.
      assert.throws(
        () => inv.stop('not-a-time' as unknown as TimeInput),
        TypeError
      );

      // Crucially, the invocation is left untouched: it can still be completed, instead
      // of being marked as ended with a span that would never be exported.
      assert.strictEqual(inv.isEnded(), false);
      assert.strictEqual(ctx.memoryExporter.getFinishedSpans().length, 0);

      inv.stop();

      const spans = ctx.memoryExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].name, 'invalid-endtime-span');
      assert.strictEqual(inv.isEnded(), true);
    });
  });
});

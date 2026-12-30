/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { TelemetryHandler, type TelemetryHandlerOptions } from '../src/handler';
import {
  SpanKind,
  context,
  diag,
  type Attributes,
  type DiagLogger,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  DataPointType,
  type MetricData,
  type MetricReader,
} from '@opentelemetry/sdk-metrics';
import {
  ATTR_GEN_AI_TOKEN_MODALITY,
  ATTR_GEN_AI_REQUEST_STREAM,
  GEN_AI_SCHEMA_URL,
  GEN_AI_TOKEN_MODALITY_VALUE_AUDIO,
  GEN_AI_TOKEN_MODALITY_VALUE_IMAGE,
  GEN_AI_TOKEN_MODALITY_VALUE_TEXT,
  METRIC_GEN_AI_CLIENT_EMBEDDINGS_DURATION,
  METRIC_GEN_AI_CLIENT_EMBEDDINGS_OPERATION_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_DURATION,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_READ_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_WRITE_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_REASONING_OUTPUT_TOKENS,
  METRIC_GEN_AI_RETRIEVAL_DURATION,
} from '../src/semconv';
import {
  createTestTelemetryContext,
  type TestTelemetryContext,
} from './helpers/test-setup';

const TEST_INSTRUMENTATION_NAME = '@opentelemetry/instrumentation-test-genai';
const TEST_INSTRUMENTATION_VERSION = '9.9.9';

/**
 * Create a handler with the required instrumentation scope pre-filled, so that
 * individual tests only specify the options they actually exercise.
 */
function createHandler(
  options: Partial<TelemetryHandlerOptions> = {}
): TelemetryHandler {
  return new TelemetryHandler({
    instrumentationName: TEST_INSTRUMENTATION_NAME,
    instrumentationVersion: TEST_INSTRUMENTATION_VERSION,
    ...options,
  });
}

/** Collect the metrics recorded so far, keyed by instrument name. */
async function collectMetricsByName(
  metricReader: MetricReader
): Promise<Map<string, MetricData>> {
  const { resourceMetrics } = await metricReader.collect();
  return new Map(
    resourceMetrics.scopeMetrics
      .flatMap(sm => sm.metrics)
      .map(metric => [metric.descriptor.name, metric])
  );
}

/** Return the attributes, count and sum of each data point of a histogram. */
function histogramPoints(
  metric: MetricData | undefined
): Array<{ attributes: Attributes; count: number; sum?: number }> {
  assert.ok(metric?.dataPointType === DataPointType.HISTOGRAM);
  return metric.dataPoints.map(({ attributes, value }) => ({
    attributes,
    count: value.count,
    sum: value.sum,
  }));
}

/**
 * Return the attributes and value of each data point of a counter, sorted by
 * token modality.
 */
function counterPoints(
  metric: MetricData | undefined
): Array<[Attributes, number]> {
  assert.ok(metric?.dataPointType === DataPointType.SUM);
  const modalityOf = (attributes: Attributes) =>
    String(attributes[ATTR_GEN_AI_TOKEN_MODALITY] ?? '');
  return metric.dataPoints
    .map(({ attributes, value }): [Attributes, number] => [attributes, value])
    .sort(([a], [b]) => modalityOf(a).localeCompare(modalityOf(b)));
}

describe('TelemetryHandler', () => {
  let ctx: TestTelemetryContext;

  beforeEach(() => {
    ctx = createTestTelemetryContext();
  });

  afterEach(async () => {
    await ctx.shutdown();
  });

  it('should initialize with default options', () => {
    const handler = createHandler();

    assert.ok(handler.getTracer());
    assert.ok(handler.getMeter());
    assert.strictEqual(handler.getDiag(), diag);
    assert.strictEqual(handler.getContentCaptureMode(), 'no_content');
  });

  it('should initialize with custom options', () => {
    const customDiag: DiagLogger = {
      verbose: () => {},
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    };

    const handler = createHandler({
      tracerProvider: ctx.tracerProvider,
      meterProvider: ctx.meterProvider,
      diag: customDiag,
      config: { captureContent: 'span_only' },
    });

    assert.ok(handler.getTracer());
    assert.ok(handler.getMeter());
    assert.strictEqual(handler.getDiag(), customDiag);
    assert.strictEqual(handler.getContentCaptureMode(), 'span_only');
  });

  it('should use the instrumentation name and version supplied by the caller', async () => {
    const instrumentationName = '@opentelemetry/instrumentation-explicit-scope';
    const instrumentationVersion = '1.2.3';
    const handler = createHandler({
      instrumentationName,
      instrumentationVersion,
      tracerProvider: ctx.tracerProvider,
      meterProvider: ctx.meterProvider,
    });

    const span = handler.getTracer().startSpan('test-scope-span');
    span.end();

    const spanRecord = ctx.memoryExporter
      .getFinishedSpans()
      .find(s => s.name === 'test-scope-span');
    assert.ok(spanRecord);
    assert.strictEqual(
      spanRecord.instrumentationScope.name,
      instrumentationName
    );
    assert.strictEqual(
      spanRecord.instrumentationScope.version,
      instrumentationVersion
    );
    // The schema URL stays owned by genai-util, not the caller.
    assert.strictEqual(
      spanRecord.instrumentationScope.schemaUrl,
      GEN_AI_SCHEMA_URL
    );

    handler.recordOperationDuration(0.5);
    const metricCollection = await ctx.metricReader.collect();
    const scopeMetric = metricCollection.resourceMetrics.scopeMetrics.find(
      sm => sm.scope.name === instrumentationName
    );
    assert.ok(scopeMetric);
    assert.strictEqual(scopeMetric.scope.version, instrumentationVersion);
    assert.strictEqual(scopeMetric.scope.schemaUrl, GEN_AI_SCHEMA_URL);
  });

  it('records retrieval duration without explicit attributes or context', async () => {
    const handler = createHandler({ meterProvider: ctx.meterProvider });
    handler.recordRetrievalDuration(0.25);

    const metrics = await collectMetricsByName(ctx.metricReader);
    assert.deepStrictEqual(
      histogramPoints(metrics.get(METRIC_GEN_AI_RETRIEVAL_DURATION)),
      [{ attributes: {}, count: 1, sum: 0.25 }]
    );
  });

  describe('recordTokenUsage', () => {
    const attributes: Attributes = {
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'gcp.gemini',
    };
    const withModality = (modality: string): Attributes => ({
      ...attributes,
      [ATTR_GEN_AI_TOKEN_MODALITY]: modality,
    });

    it('should record input and output tokens once on the operation histograms, without a modality', async () => {
      const handler = createHandler({ meterProvider: ctx.meterProvider });
      handler.recordInferenceTokenUsage(
        {
          inputTokenCount: 300,
          outputTokenCount: 40,
        },
        attributes
      );

      const metrics = await collectMetricsByName(ctx.metricReader);
      assert.deepStrictEqual(
        histogramPoints(
          metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS)
        ),
        [{ attributes, count: 1, sum: 300 }]
      );
      assert.deepStrictEqual(
        histogramPoints(
          metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS)
        ),
        [{ attributes, count: 1, sum: 40 }]
      );
    });

    it('should record the sum across modalities on the operation histograms', async () => {
      const handler = createHandler({ meterProvider: ctx.meterProvider });
      handler.recordInferenceTokenUsage(
        {
          inputTokenCount: 300,
          outputTokenCount: 42,
          tokenUsageByModality: {
            inputTokens: { text: 100, image: 200, audio: -5 },
            outputTokens: { text: 30, audio: 12 },
          },
        },
        attributes
      );

      const metrics = await collectMetricsByName(ctx.metricReader);
      assert.deepStrictEqual(
        histogramPoints(
          metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS)
        ),
        [{ attributes, count: 1, sum: 300 }]
      );
      assert.deepStrictEqual(
        histogramPoints(
          metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS)
        ),
        [{ attributes, count: 1, sum: 42 }]
      );
    });

    it('should split the usage counters by modality, omit zero counts, and omit modality on reasoning tokens', async () => {
      const handler = createHandler({ meterProvider: ctx.meterProvider });
      handler.recordInferenceTokenUsage(
        {
          inputTokenCount: 250,
          outputTokenCount: 40,
          reasoningTokenCount: 300,
          tokenUsageByModality: {
            inputTokens: { text: 100, image: 150 },
            outputTokens: { text: 40, audio: 0 },
            cacheReadTokens: { text: 60 },
            cacheWriteTokens: { text: 20, audio: 50 },
          },
        },
        attributes
      );

      const metrics = await collectMetricsByName(ctx.metricReader);
      assert.deepStrictEqual(
        counterPoints(
          metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS)
        ),
        [
          [withModality(GEN_AI_TOKEN_MODALITY_VALUE_IMAGE), 150],
          [withModality(GEN_AI_TOKEN_MODALITY_VALUE_TEXT), 100],
        ]
      );
      // Zero modality counts (audio: 0) must not be emitted on usage counters.
      assert.deepStrictEqual(
        counterPoints(
          metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS)
        ),
        [[withModality(GEN_AI_TOKEN_MODALITY_VALUE_TEXT), 40]]
      );
      assert.deepStrictEqual(
        counterPoints(
          metrics.get(
            METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_READ_INPUT_TOKENS
          )
        ),
        [[withModality(GEN_AI_TOKEN_MODALITY_VALUE_TEXT), 60]]
      );
      assert.deepStrictEqual(
        counterPoints(
          metrics.get(
            METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_WRITE_INPUT_TOKENS
          )
        ),
        [
          [withModality(GEN_AI_TOKEN_MODALITY_VALUE_AUDIO), 50],
          [withModality(GEN_AI_TOKEN_MODALITY_VALUE_TEXT), 20],
        ]
      );
      // Reasoning tokens do not define `gen_ai.token.modality`.
      assert.deepStrictEqual(
        counterPoints(
          metrics.get(
            METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_REASONING_OUTPUT_TOKENS
          )
        ),
        [[attributes, 300]]
      );
    });

    it('should omit unreported subset token usage counters when token usage is present', async () => {
      const handler = createHandler({ meterProvider: ctx.meterProvider });
      handler.recordInferenceTokenUsage(
        {
          inputTokenCount: 100,
          outputTokenCount: 50,
          tokenUsageByModality: {
            inputTokens: { text: 100 },
            outputTokens: { text: 50 },
          },
        },
        attributes
      );

      const metrics = await collectMetricsByName(ctx.metricReader);

      // inputTokens was only reported for text: should only record text, no audio/image/unknown: 0
      assert.deepStrictEqual(
        counterPoints(
          metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS)
        ),
        [[withModality(GEN_AI_TOKEN_MODALITY_VALUE_TEXT), 100]]
      );

      // outputTokens was only reported for text: should only record text, no audio/image/unknown: 0
      assert.deepStrictEqual(
        counterPoints(
          metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS)
        ),
        [[withModality(GEN_AI_TOKEN_MODALITY_VALUE_TEXT), 50]]
      );

      // cacheReadTokens, cacheWriteTokens, and reasoningTokens were not reported:
      // usage counters MUST only record strictly positive contributions.
      for (const name of [
        METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_READ_INPUT_TOKENS,
        METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_WRITE_INPUT_TOKENS,
        METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_REASONING_OUTPUT_TOKENS,
      ]) {
        assert.strictEqual(
          metrics.get(name),
          undefined,
          `Expected no measurement for unreported counter ${name}`
        );
      }
    });

    it('should omit explicit 0 counts from usage counters', async () => {
      const handler = createHandler({ meterProvider: ctx.meterProvider });
      handler.recordInferenceTokenUsage(
        {
          inputTokenCount: 100,
          outputTokenCount: 50,
          reasoningTokenCount: 0,
          tokenUsageByModality: {
            inputTokens: { text: 100 },
            outputTokens: { text: 50 },
            cacheReadTokens: { text: 0 },
            cacheWriteTokens: { text: 0, image: 0 },
          },
        },
        attributes
      );

      const metrics = await collectMetricsByName(ctx.metricReader);
      for (const name of [
        METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_READ_INPUT_TOKENS,
        METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_WRITE_INPUT_TOKENS,
        METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_REASONING_OUTPUT_TOKENS,
      ]) {
        assert.strictEqual(
          metrics.get(name),
          undefined,
          `Expected no measurement for zero-valued counter ${name}`
        );
      }
    });

    for (const testCase of [
      { label: 'undefined', usage: undefined },
      { label: 'empty object ({})', usage: {} },
    ]) {
      it(`should record 0 on histograms and omit usage counters when usage is ${testCase.label}`, async () => {
        const handler = createHandler({ meterProvider: ctx.meterProvider });
        handler.recordInferenceTokenUsage(testCase.usage, attributes);

        const metrics = await collectMetricsByName(ctx.metricReader);

        assert.deepStrictEqual(
          histogramPoints(
            metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS)
          ),
          [{ attributes, count: 1, sum: 0 }]
        );
        assert.deepStrictEqual(
          histogramPoints(
            metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS)
          ),
          [{ attributes, count: 1, sum: 0 }]
        );

        for (const name of [
          METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS,
          METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS,
          METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_READ_INPUT_TOKENS,
          METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_WRITE_INPUT_TOKENS,
          METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_REASONING_OUTPUT_TOKENS,
        ]) {
          assert.strictEqual(
            metrics.get(name),
            undefined,
            `Expected no measurement for ${name} when usage is ${testCase.label}`
          );
        }
      });
    }

    it('should record inference duration, embeddings duration, and embeddings token usage metrics', async () => {
      const handler = createHandler({ meterProvider: ctx.meterProvider });
      const embAttrs: Attributes = {
        'gen_ai.operation.name': 'embeddings',
        'gen_ai.provider.name': 'openai',
      };

      handler.recordInferenceDuration(0.25, attributes);
      handler.recordEmbeddingsDuration(0.15, embAttrs);
      handler.recordEmbeddingsTokenUsage(42, embAttrs);
      handler.recordEmbeddingsTokenUsage(undefined, embAttrs);
      handler.recordEmbeddingsTokenUsage(-5, embAttrs);

      const metrics = await collectMetricsByName(ctx.metricReader);
      assert.deepStrictEqual(
        histogramPoints(metrics.get(METRIC_GEN_AI_CLIENT_INFERENCE_DURATION)),
        [{ attributes, count: 1, sum: 0.25 }]
      );
      assert.deepStrictEqual(
        histogramPoints(metrics.get(METRIC_GEN_AI_CLIENT_EMBEDDINGS_DURATION)),
        [{ attributes: embAttrs, count: 1, sum: 0.15 }]
      );
      // 42 + 0 (from undefined); -5 is skipped.
      assert.deepStrictEqual(
        histogramPoints(
          metrics.get(METRIC_GEN_AI_CLIENT_EMBEDDINGS_OPERATION_INPUT_TOKENS)
        ),
        [{ attributes: embAttrs, count: 2, sum: 42 }]
      );
    });
  });

  it('should resolve content capture mode with explicit config taking precedence over dynamic env', () => {
    const origEnv = process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT;
    try {
      delete process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT;

      const warnings: string[] = [];
      const customDiag: DiagLogger = {
        verbose: () => {},
        debug: () => {},
        info: () => {},
        warn: (msg: string) => warnings.push(msg),
        error: () => {},
      };

      // 1. Handler without explicit captureContent dynamically follows env var (case-insensitive)
      const handlerFromEnv = createHandler({ diag: customDiag });
      assert.strictEqual(handlerFromEnv.getContentCaptureMode(), 'no_content');
      assert.strictEqual(handlerFromEnv.shouldCaptureContent(), false);

      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT = 'SPAN_ONLY';
      assert.strictEqual(handlerFromEnv.getContentCaptureMode(), 'span_only');
      assert.strictEqual(handlerFromEnv.shouldCaptureContent(), true);

      // 2. Explicit config overrides env var (e.g. per-instrumentation opt-out/opt-in)
      const handlerOptOut = createHandler({
        diag: customDiag,
        config: { captureContent: 'no_content' },
      });
      assert.strictEqual(handlerOptOut.getContentCaptureMode(), 'no_content');
      assert.strictEqual(handlerOptOut.shouldCaptureContent(), false);

      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT = 'NO_CONTENT';
      assert.strictEqual(handlerFromEnv.getContentCaptureMode(), 'no_content');
      const handlerOptIn = createHandler({
        diag: customDiag,
        config: { captureContent: 'span_only' },
      });
      assert.strictEqual(handlerOptIn.getContentCaptureMode(), 'span_only');
      assert.strictEqual(handlerOptIn.shouldCaptureContent(), true);

      // 3. Clearing or blanking env falls back to default no_content without warning
      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT = '   ';
      assert.strictEqual(handlerFromEnv.getContentCaptureMode(), 'no_content');
      assert.strictEqual(handlerOptIn.getContentCaptureMode(), 'span_only');
      assert.strictEqual(warnings.length, 0);

      // 4. Invalid env value fails closed, logs once per distinct invalid value through handler diag
      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT = 'invalid';
      assert.strictEqual(handlerFromEnv.getContentCaptureMode(), 'no_content');
      assert.strictEqual(handlerFromEnv.shouldCaptureContent(), false);
      assert.strictEqual(handlerFromEnv.getContentCaptureMode(), 'no_content');
      assert.strictEqual(warnings.length, 1);

      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT = 'another-bad';
      assert.strictEqual(handlerFromEnv.getContentCaptureMode(), 'no_content');
      assert.strictEqual(warnings.length, 2);

      // 5. Invalid explicit config fails closed even if env var is SPAN_ONLY
      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT = 'SPAN_ONLY';
      const handlerInvalidConfig = createHandler({
        diag: customDiag,
        config: {
          captureContent: 'invalid-config' as unknown as 'no_content',
        },
      });
      assert.strictEqual(
        handlerInvalidConfig.getContentCaptureMode(),
        'no_content'
      );
      assert.strictEqual(warnings.length, 3);
    } finally {
      if (origEnv !== undefined) {
        process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT = origEnv;
      } else {
        delete process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT;
      }
    }
  });

  it('should determine whether to capture content based on mode', () => {
    const origEnv = process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT;
    try {
      delete process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT;

      // 1. Defaults to false when mode is no_content
      const handlerDefault = createHandler();
      assert.strictEqual(handlerDefault.shouldCaptureContent(), false);

      // 2. True when capture mode is span_only
      const handlerSpanOnly = createHandler({
        config: { captureContent: 'span_only' },
      });
      assert.strictEqual(handlerSpanOnly.shouldCaptureContent(), true);
    } finally {
      if (origEnv !== undefined) {
        process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT = origEnv;
      } else {
        delete process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT;
      }
    }
  });

  it('should start inference, embedding, and tool invocations with appropriate span kinds', () => {
    const handler = new TelemetryHandler({
      instrumentationName: 'test',
      instrumentationVersion: '1.2.3',
      tracerProvider: ctx.tracerProvider,
    });

    const inference = handler.startInference({
      providerName: 'openai',
      operationName: 'chat',
      requestModel: 'gpt-4o',
    });
    inference.stop();

    const embedding = handler.startEmbedding({
      providerName: 'openai',
      requestModel: 'text-embedding-3-small',
    });
    embedding.stop();

    const tool = handler.startTool({
      toolName: 'calculator',
    });
    tool.stop();

    const localAgent = handler.startLocalAgent({
      agentName: 'LocalAgent',
    });
    localAgent.stop();

    const remoteAgent = handler.startRemoteAgent({
      providerName: 'openai',
      agentName: 'RemoteAgent',
    });
    remoteAgent.stop();

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 5);

    const [infSpan, embSpan, toolSpan, localAgentSpan, remoteAgentSpan] = spans;
    assert.strictEqual(infSpan.name, 'chat gpt-4o');
    assert.strictEqual(infSpan.kind, SpanKind.CLIENT);

    assert.strictEqual(embSpan.name, 'embeddings text-embedding-3-small');
    assert.strictEqual(embSpan.kind, SpanKind.CLIENT);

    assert.strictEqual(toolSpan.name, 'execute_tool calculator');
    assert.strictEqual(toolSpan.kind, SpanKind.INTERNAL);

    assert.strictEqual(localAgentSpan.name, 'invoke_agent LocalAgent');
    assert.strictEqual(localAgentSpan.kind, SpanKind.INTERNAL);

    assert.strictEqual(remoteAgentSpan.name, 'invoke_agent RemoteAgent');
    assert.strictEqual(remoteAgentSpan.kind, SpanKind.CLIENT);
  });

  it('should nest invocations started inside another invocation context', () => {
    const contextManager = new AsyncLocalStorageContextManager();
    context.setGlobalContextManager(contextManager.enable());

    try {
      const handler = new TelemetryHandler({
        instrumentationName: 'test',
        instrumentationVersion: '1.2.3',
        tracerProvider: ctx.tracerProvider,
      });

      const inference = handler.startInference({
        providerName: 'openai',
        operationName: 'chat',
        requestModel: 'gpt-4o',
      });

      // Started without an explicit parentContext: it must pick up the active
      // invocation context.
      inference.withContext(() => {
        handler.startTool({ toolName: 'calculator' }).stop();
        // Explicit parentContext must work outside of withContext() as well.
        handler
          .startEmbedding({
            providerName: 'openai',
            requestModel: 'text-embedding-3-small',
            parentContext: context.active(),
          })
          .stop();
      });

      inference.stop();

      const spans = ctx.memoryExporter.getFinishedSpans();

      // The invocation's span is encapsulated, but it is exported like any other
      // span once the invocation is stopped.
      const inferenceSpan = spans.find(s => s.name === 'chat gpt-4o');
      assert.ok(inferenceSpan);
      const inferenceSpanId = inferenceSpan.spanContext().spanId;

      const toolSpan = spans.find(s => s.name === 'execute_tool calculator');
      assert.ok(toolSpan);
      assert.strictEqual(toolSpan.parentSpanContext?.spanId, inferenceSpanId);

      const embeddingSpan = spans.find(
        s => s.name === 'embeddings text-embedding-3-small'
      );
      assert.ok(embeddingSpan);
      assert.strictEqual(
        embeddingSpan.parentSpanContext?.spanId,
        inferenceSpanId
      );
    } finally {
      context.disable();
    }
  });

  it('should delegate wrapAsyncStream to the wrapAsyncStream function', async () => {
    const handler = new TelemetryHandler({
      instrumentationName: 'test',
      instrumentationVersion: '1.2.3',
      tracerProvider: ctx.tracerProvider,
    });
    const invocation = handler.startInference({ providerName: 'openai' });

    async function* gen() {
      yield 'chunk1';
      yield 'chunk2';
    }

    const wrapped = handler.wrapAsyncStream(gen(), { invocation });
    const chunks: string[] = [];
    for await (const c of wrapped) {
      chunks.push(c);
    }

    assert.deepStrictEqual(chunks, ['chunk1', 'chunk2']);

    // The wrapper owns the tail of the invocation: draining the stream stops it,
    // so the span is ended and exported without the caller calling stop().
    assert.strictEqual(invocation.isEnded(), true);

    const spans = ctx.memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].attributes[ATTR_GEN_AI_REQUEST_STREAM], true);
  });
});

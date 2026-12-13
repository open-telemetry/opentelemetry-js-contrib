/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { ValueType } from '@opentelemetry/api';
import {
  DataPointType,
  MeterProvider,
  MetricReader,
  type MetricData,
} from '@opentelemetry/sdk-metrics';
import {
  createCacheReadInputTokenUsageCounter,
  createCacheWriteInputTokenUsageCounter,
  createClientInvokeAgentDurationHistogram,
  createDurationHistogram,
  createEmbeddingsDurationHistogram,
  createEmbeddingsInputTokenOperationHistogram,
  createExecuteToolDurationHistogram,
  createInferenceDurationHistogram,
  createInputTokenOperationHistogram,
  createInputTokenUsageCounter,
  createInvokeAgentDurationHistogram,
  createInvokeAgentInferenceCallsHistogram,
  createInvokeAgentToolCallsHistogram,
  createOutputTokenOperationHistogram,
  createOutputTokenUsageCounter,
  createReasoningOutputTokenUsageCounter,
  createTimeToFirstChunkHistogram,
  createTimePerOutputChunkHistogram,
} from '../src/metrics';
import {
  METRIC_GEN_AI_CLIENT_EMBEDDINGS_DURATION,
  METRIC_GEN_AI_CLIENT_EMBEDDINGS_OPERATION_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_DURATION,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_TIME_PER_OUTPUT_CHUNK,
  METRIC_GEN_AI_CLIENT_INFERENCE_TIME_TO_FIRST_CHUNK,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_READ_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_WRITE_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_REASONING_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INVOKE_AGENT_DURATION,
  METRIC_GEN_AI_CLIENT_OPERATION_DURATION,
  METRIC_GEN_AI_EXECUTE_TOOL_DURATION,
  METRIC_GEN_AI_INVOKE_AGENT_DURATION,
  METRIC_GEN_AI_INVOKE_AGENT_INFERENCE_CALLS,
  METRIC_GEN_AI_INVOKE_AGENT_TOOL_CALLS,
} from '../src/semconv';

class TestMetricReader extends MetricReader {
  protected async onForceFlush(): Promise<void> {}
  protected async onShutdown(): Promise<void> {}
}

describe('GenAI Metrics Helpers', () => {
  let meterProvider: MeterProvider;
  let metricReader: TestMetricReader;

  beforeEach(() => {
    metricReader = new TestMetricReader();
    meterProvider = new MeterProvider({ readers: [metricReader] });
  });

  afterEach(async () => {
    await meterProvider.shutdown();
  });

  async function collectMetrics(): Promise<Map<string, MetricData>> {
    const { resourceMetrics } = await metricReader.collect();
    return new Map(
      resourceMetrics.scopeMetrics
        .flatMap(sm => sm.metrics)
        .map(metric => [metric.descriptor.name, metric])
    );
  }

  const EXPECTED_DURATION_BUCKETS = [
    0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60,
  ];
  const EXPECTED_AGENT_DURATION_BUCKETS = [
    0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 7200,
    21600, 43200, 86400,
  ];

  it('should create operation, inference, embeddings, and execute_tool duration histograms', async () => {
    const meter = meterProvider.getMeter('test-meter');
    createDurationHistogram(meter).record(0.5);
    createInferenceDurationHistogram(meter).record(0.5);
    createEmbeddingsDurationHistogram(meter).record(0.5);
    createExecuteToolDurationHistogram(meter).record(0.5);

    const metrics = await collectMetrics();
    for (const name of [
      METRIC_GEN_AI_CLIENT_OPERATION_DURATION,
      METRIC_GEN_AI_CLIENT_INFERENCE_DURATION,
      METRIC_GEN_AI_CLIENT_EMBEDDINGS_DURATION,
      METRIC_GEN_AI_EXECUTE_TOOL_DURATION,
    ]) {
      const metric = metrics.get(name);
      assert.ok(metric?.dataPointType === DataPointType.HISTOGRAM, name);
      assert.strictEqual(metric.descriptor.unit, 's', name);
      assert.deepStrictEqual(
        metric.dataPoints[0].value.buckets.boundaries,
        EXPECTED_DURATION_BUCKETS,
        name
      );
    }
  });

  it('should create token operation histograms', async () => {
    const meter = meterProvider.getMeter('test-meter');
    createInputTokenOperationHistogram(meter).record(10);
    createOutputTokenOperationHistogram(meter).record(20);
    createEmbeddingsInputTokenOperationHistogram(meter).record(30);

    const metrics = await collectMetrics();
    for (const name of [
      METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS,
      METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS,
      METRIC_GEN_AI_CLIENT_EMBEDDINGS_OPERATION_INPUT_TOKENS,
    ]) {
      const metric = metrics.get(name);
      assert.ok(metric?.dataPointType === DataPointType.HISTOGRAM, name);
      assert.strictEqual(metric.descriptor.unit, '{token}');
      assert.strictEqual(metric.descriptor.valueType, ValueType.INT);
      assert.deepStrictEqual(
        metric.dataPoints[0].value.buckets.boundaries,
        [
          1, 4, 16, 64, 256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304,
          16777216, 67108864,
        ]
      );
    }
  });

  it('should create token usage counters', async () => {
    const meter = meterProvider.getMeter('test-meter');
    createInputTokenUsageCounter(meter).add(1);
    createOutputTokenUsageCounter(meter).add(1);
    createCacheReadInputTokenUsageCounter(meter).add(1);
    createCacheWriteInputTokenUsageCounter(meter).add(1);
    createReasoningOutputTokenUsageCounter(meter).add(1);

    const metrics = await collectMetrics();
    for (const name of [
      METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS,
      METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS,
      METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_READ_INPUT_TOKENS,
      METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_WRITE_INPUT_TOKENS,
      METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_REASONING_OUTPUT_TOKENS,
    ]) {
      const metric = metrics.get(name);
      assert.ok(metric?.dataPointType === DataPointType.SUM, name);
      assert.strictEqual(metric.isMonotonic, true);
      assert.strictEqual(metric.descriptor.unit, '{token}');
      assert.strictEqual(metric.descriptor.valueType, ValueType.INT);
    }
  });

  it('should create streaming latency histograms', async () => {
    const meter = meterProvider.getMeter('test-meter');
    createTimeToFirstChunkHistogram(meter).record(0.1);
    createTimePerOutputChunkHistogram(meter).record(0.02);

    const metrics = await collectMetrics();
    for (const name of [
      METRIC_GEN_AI_CLIENT_INFERENCE_TIME_TO_FIRST_CHUNK,
      METRIC_GEN_AI_CLIENT_INFERENCE_TIME_PER_OUTPUT_CHUNK,
    ]) {
      const metric = metrics.get(name);
      assert.ok(metric?.dataPointType === DataPointType.HISTOGRAM, name);
      assert.strictEqual(metric.descriptor.unit, 's', name);
      assert.deepStrictEqual(
        metric.dataPoints[0].value.buckets.boundaries,
        EXPECTED_DURATION_BUCKETS,
        name
      );
    }
  });

  it('should create agent invocation histograms', async () => {
    const meter = meterProvider.getMeter('test-meter');
    createInvokeAgentDurationHistogram(meter).record(1.5);
    createInvokeAgentInferenceCallsHistogram(meter).record(3);
    createInvokeAgentToolCallsHistogram(meter).record(2);
    createClientInvokeAgentDurationHistogram(meter).record(0.5);

    const metrics = await collectMetrics();

    const invokeAgentDuration = metrics.get(
      METRIC_GEN_AI_INVOKE_AGENT_DURATION
    );
    assert.ok(invokeAgentDuration?.dataPointType === DataPointType.HISTOGRAM);
    assert.strictEqual(invokeAgentDuration.descriptor.unit, 's');
    assert.deepStrictEqual(
      invokeAgentDuration.dataPoints[0].value.buckets.boundaries,
      EXPECTED_AGENT_DURATION_BUCKETS
    );

    const inferenceCalls = metrics.get(
      METRIC_GEN_AI_INVOKE_AGENT_INFERENCE_CALLS
    );
    assert.ok(inferenceCalls?.dataPointType === DataPointType.HISTOGRAM);
    assert.strictEqual(inferenceCalls.descriptor.unit, '{inference_call}');
    assert.strictEqual(inferenceCalls.descriptor.valueType, ValueType.INT);
    assert.deepStrictEqual(
      inferenceCalls.dataPoints[0].value.buckets.boundaries,
      [1, 2, 4, 8, 16, 32, 64, 128]
    );

    const toolCalls = metrics.get(METRIC_GEN_AI_INVOKE_AGENT_TOOL_CALLS);
    assert.ok(toolCalls?.dataPointType === DataPointType.HISTOGRAM);
    assert.strictEqual(toolCalls.descriptor.unit, '{tool_call}');
    assert.strictEqual(toolCalls.descriptor.valueType, ValueType.INT);
    assert.deepStrictEqual(
      toolCalls.dataPoints[0].value.buckets.boundaries,
      [1, 2, 4, 8, 16, 32, 64, 128]
    );

    const clientInvokeAgentDuration = metrics.get(
      METRIC_GEN_AI_CLIENT_INVOKE_AGENT_DURATION
    );
    assert.ok(
      clientInvokeAgentDuration?.dataPointType === DataPointType.HISTOGRAM
    );
    assert.strictEqual(clientInvokeAgentDuration.descriptor.unit, 's');
    assert.deepStrictEqual(
      clientInvokeAgentDuration.dataPoints[0].value.buckets.boundaries,
      EXPECTED_AGENT_DURATION_BUCKETS
    );
  });
});

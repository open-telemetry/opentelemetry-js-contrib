/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Conformance driver script invoked by `otel-conformance` (configured in
 * `conformance.yaml`) to emit OTLP telemetry from the compiled
 * `@opentelemetry/instrumentation-beeai` CommonJS bundle (`../../dist/index.cjs`)
 * for Weaver semantic-convention validation.
 *
 * Sets up OpenTelemetry trace and metric providers exporting over OTLP gRPC,
 * instruments `beeai-framework`, executes one scenario backed by real
 * `OpenAIChatModel` / `OpenAIEmbeddingModel` clients against `genai-mock-server`
 * (`OPENAI_API_ENDPOINT`), and shuts down the providers so telemetry is flushed
 * before exit.
 *
 * Usage (run via `npm run test:conformance -w @opentelemetry/instrumentation-beeai`):
 *   node beeai.cjs [agent|chat|embeddings|tool]  (defaults to `tool`)
 */

const assert = require('node:assert/strict');
const { BeeAIInstrumentation } = require('../../dist/index.cjs');
const {
  TracerProvider,
  SimpleSpanProcessor,
} = require('@opentelemetry/sdk-trace');
const {
  MeterProvider,
  PeriodicExportingMetricReader,
} = require('@opentelemetry/sdk-metrics');
const {
  OTLPTraceExporter,
} = require('@opentelemetry/exporter-trace-otlp-grpc');
const {
  OTLPMetricExporter,
} = require('@opentelemetry/exporter-metrics-otlp-grpc');

async function main() {
  const tracing = new TracerProvider({
    spanProcessors: [
      new SimpleSpanProcessor({ exporter: new OTLPTraceExporter() }),
    ],
  });
  const metering = new MeterProvider({
    readers: [
      new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() }),
    ],
  });
  const instrumentation = new BeeAIInstrumentation();
  instrumentation.setTracerProvider(tracing);
  instrumentation.setMeterProvider(metering);

  const {
    OpenAIChatModel,
  } = require('beeai-framework/adapters/openai/backend/chat');
  const {
    OpenAIEmbeddingModel,
  } = require('beeai-framework/adapters/openai/backend/embedding');
  const { UserMessage } = require('beeai-framework/backend/message');
  const { ReActAgent } = require('beeai-framework/agents/react/agent');
  const {
    UnconstrainedMemory,
  } = require('beeai-framework/memory/unconstrainedMemory');
  const { DynamicTool, StringToolOutput } = require('beeai-framework');
  const { z } = require('zod');

  const mode = process.argv[2] || 'tool';
  try {
    if (mode === 'agent') {
      const llm = new OpenAIChatModel('gpt-4o-mini');
      const agent = new ReActAgent({
        llm,
        memory: new UnconstrainedMemory(),
        tools: [],
      });
      const res = await agent.run({ prompt: 'hello' });
      assert.equal(res.result.text, 'This is a mock streamed response.');
    } else if (mode === 'chat') {
      const llm = new OpenAIChatModel('gpt-4o-mini');
      const res = await llm.create({ messages: [new UserMessage('hello')] });
      assert.equal(
        res.getTextContent(),
        'This is a response from the mock server.'
      );
    } else if (mode === 'embeddings') {
      const embedder = new OpenAIEmbeddingModel('text-embedding-3-small');
      const res = await embedder.create({ values: ['hello'] });
      assert.equal(res.embeddings.length, 1);
    } else {
      const tool = new DynamicTool({
        name: 'test_tool',
        description: 'Offline conformance tool scenario',
        inputSchema: z.object({ input: z.string() }),
        handler: async () => new StringToolOutput('tool result'),
      });
      const res = await tool.run({ input: 'hello' });
      assert.equal(res.getTextContent(), 'tool result');
    }
  } finally {
    instrumentation.disable();
    await tracing.shutdown();
    await metering.shutdown();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

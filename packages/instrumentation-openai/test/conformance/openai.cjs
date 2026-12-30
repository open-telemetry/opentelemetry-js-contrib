/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

const { OpenAIInstrumentation } = require('../../dist/index.cjs');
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

const streamingPrompt = 'otel-conformance-private-stream-prompt';
async function runChatStream(client, operation, model) {
  const rejected = operation === 'chat-stream-request-error';
  try {
    const stream = await client.chat.completions.create({
      model,
      messages: [
        {
          role: 'user',
          content: rejected ? '[MOCK_BAD_REQUEST]' : streamingPrompt,
        },
      ],
      stream: true,
      stream_options: { include_usage: true },
    });
    let chunks = 0;
    for await (const chunk of stream) {
      if (
        operation === 'chat-stream-break' &&
        chunk.choices[0]?.delta.content
      ) {
        if (++chunks === 2) break;
      }
    }
  } catch (error) {
    // A rejected request is an expected workload outcome. Weaver and the
    // manifest validate the resulting telemetry; unexpected errors still fail.
    if (!rejected || error.status !== 400 || error.code !== 'mock_rejected') {
      throw error;
    }
  }
}

async function runResponsesStream(client, model) {
  const stream = await client.responses.create({
    model,
    input: streamingPrompt,
    instructions: 'Keep it short.',
    store: false,
    stream: true,
  });
  for await (const event of stream) {
    // Consume the stream so the instrumentation can observe its full lifecycle.
    void event;
  }
}

async function main(operation) {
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
  const instrumentation = new OpenAIInstrumentation();
  instrumentation.setTracerProvider(tracing);
  instrumentation.setMeterProvider(metering);
  try {
    const { OpenAI } = require('openai');
    const client = new OpenAI({ maxRetries: 0 });
    const model = 'gpt-4o-mini';
    switch (operation) {
      case 'chat':
        await client.chat.completions.create({
          model,
          messages: [{ role: 'user', content: 'hello' }],
        });
        break;
      case 'chat-stream':
      case 'chat-stream-break':
      case 'chat-stream-request-error':
        await runChatStream(client, operation, model);
        break;
      case 'responses-stream':
        await runResponsesStream(client, model);
        break;
      case 'responses':
        await client.responses.create({
          model,
          input: 'hello',
          instructions: 'Keep it short.',
        });
        break;
      case 'embeddings':
      case 'embeddings-default':
        await client.embeddings.create({
          model: 'text-embedding-3-small',
          input: 'hello',
          ...(operation === 'embeddings' && { encoding_format: 'float' }),
        });
        break;
      default:
        throw new Error(`Unknown scenario: ${operation}`);
    }
  } finally {
    instrumentation.disable();
    await Promise.all([tracing.shutdown(), metering.shutdown()]);
  }
}

main(process.argv[2] ?? '').catch(error => {
  console.error(error);
  process.exitCode = 1;
});

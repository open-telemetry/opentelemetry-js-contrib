/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

const { AnthropicInstrumentation } = require('../../dist/index.cjs');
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

const request = {
  model: 'claude-sonnet-4-20250514',
  system: 'You are a helpful assistant.',
  messages: [{ role: 'user', content: 'Say this is a test' }],
  max_tokens: 100,
  temperature: 0.5,
  top_p: 0.9,
  top_k: 10,
  stop_sequences: ['\n\n'],
};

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
  const instrumentation = new AnthropicInstrumentation();
  instrumentation.setTracerProvider(tracing);
  instrumentation.setMeterProvider(metering);
  try {
    const { Anthropic, NotFoundError } = require('@anthropic-ai/sdk');
    const client = new Anthropic({ maxRetries: 0 });
    switch (operation) {
      case 'inference':
        await client.messages.create(request);
        break;
      case 'streaming': {
        const stream = await client.messages.create({
          ...request,
          stream: true,
        });
        for await (const event of stream) void event;
        break;
      }
      case 'streaming-helper':
        await client.messages.stream(request).finalMessage();
        break;
      case 'request-error': {
        const missing = client.withOptions({
          baseURL: `${client.baseURL}/missing`,
        });
        try {
          await missing.messages.create(request);
        } catch (error) {
          if (error instanceof NotFoundError) break;
          throw error;
        }
        throw new Error('Expected the request to be rejected');
      }
      default:
        throw new Error(`Unknown scenario: ${operation}`);
    }
  } finally {
    instrumentation.disable();
    await Promise.all([tracing.shutdown(), metering.shutdown()]);
  }
}

main(process.argv[2]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

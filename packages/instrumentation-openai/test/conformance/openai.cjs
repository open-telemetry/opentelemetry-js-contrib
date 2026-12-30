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
    const client = new OpenAI();
    const model = 'gpt-4o-mini';
    switch (operation) {
      case 'chat':
        await client.chat.completions.create({
          model,
          messages: [{ role: 'user', content: 'hello' }],
        });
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
      case 'tool-calling': {
        const messages = [
          { role: 'user', content: "What's the weather in Seattle today?" },
        ];
        const tools = [
          {
            type: 'function',
            function: {
              name: 'get_current_weather',
              description: 'Get the current weather in a given location',
              parameters: {
                type: 'object',
                properties: {
                  location: { type: 'string' },
                },
                required: ['location'],
                additionalProperties: false,
              },
            },
          },
        ];
        const first = await client.chat.completions.create({
          model,
          messages,
          tools,
          tool_choice: 'auto',
        });
        const assistant = first.choices[0].message;
        messages.push(assistant);
        for (const call of assistant.tool_calls ?? []) {
          const { location } = JSON.parse(call.function.arguments);
          messages.push({
            role: 'tool',
            content: `70 degrees and sunny in ${location}`,
            tool_call_id: call.id,
          });
        }
        await client.chat.completions.create({
          model,
          messages,
          tools,
        });
        break;
      }
      case 'structured-output':
        await client.chat.completions.create({
          model,
          messages: [
            { role: 'user', content: 'What is the weather in Seattle?' },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'forecast',
              strict: true,
              schema: {
                type: 'object',
                properties: {
                  location: { type: 'string' },
                  temperature: { type: 'integer' },
                },
                required: ['location', 'temperature'],
                additionalProperties: false,
              },
            },
          },
        });
        break;
      case 'multimodal':
        await client.chat.completions.create({
          model,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'What is in this image?' },
                {
                  type: 'image_url',
                  image_url: {
                    url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
                  },
                },
              ],
            },
          ],
        });
        await client.chat.completions.create({
          model: 'gpt-4o-audio-preview',
          modalities: ['text', 'audio'],
          audio: { voice: 'alloy', format: 'wav' },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Repeat what you hear.' },
                {
                  type: 'input_audio',
                  input_audio: { data: 'bW9jaw==', format: 'wav' },
                },
              ],
            },
          ],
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

main(process.argv[2]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

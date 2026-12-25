/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

const assert = require('node:assert/strict');
const { SpanStatusCode } = require('@opentelemetry/api');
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
const chatOutput = 'This is a mock streamed response.';
const responsesOutput = 'This is a response from the mock server.';
const streamError = {
  message: 'The mock provider failed after sending a chunk.',
  type: 'server_error',
  code: 'mock_stream_failure',
};

class ObservedSpanProcessor extends SimpleSpanProcessor {
  endedSpans = [];

  onEnd(span) {
    this.endedSpans.push(span);
    super.onEnd(span);
  }
}

class ObservedMetricExporter extends OTLPMetricExporter {
  batches = [];

  export(metrics, callback) {
    this.batches.push(metrics);
    super.export(metrics, callback);
  }
}

async function runChatStream(client, operation, model, endedSpans) {
  const rejected = operation === 'chat-stream-request-error';
  const request = client.chat.completions.create({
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

  if (rejected) {
    await assert.rejects(request, { status: 400, code: 'mock_rejected' });
    return [];
  }

  const stream = await request;
  assert.equal(endedSpans.length, 0, 'span ended before stream consumption');
  const pieces = [];
  let finishReason;
  const consume = async () => {
    for await (const chunk of stream) {
      assert.equal(
        endedSpans.length,
        0,
        'span ended before stream termination'
      );
      const choice = chunk.choices[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (choice?.delta.content) {
        pieces.push(choice.delta.content);
        if (operation === 'chat-stream-break' && pieces.length === 2) break;
      }
    }
  };

  if (operation === 'chat-stream-error') {
    await assert.rejects(consume, { code: streamError.code });
    assert.deepEqual(pieces, ['partial-stream-text']);
    assert.equal(finishReason, undefined);
  } else {
    await consume();
    if (operation === 'chat-stream-break') {
      assert.deepEqual(pieces, ['This ', 'is ']);
      assert.equal(finishReason, undefined);
      assert.equal(stream.controller.signal.aborted, true);
    } else {
      assert.ok(pieces.length > 1, 'expected multiple text chunks');
      assert.equal(pieces.join(''), chatOutput);
      assert.equal(finishReason, 'stop');
    }
  }
  return pieces;
}

async function runResponsesStream(client, model, endedSpans) {
  const stream = await client.responses.create({
    model,
    input: streamingPrompt,
    instructions: 'Keep it short.',
    store: false,
    stream: true,
  });
  assert.equal(endedSpans.length, 0, 'span ended before stream consumption');
  let completed = false;
  const pieces = [];
  for await (const event of stream) {
    if (event.type === 'response.output_text.delta' && event.delta)
      pieces.push(event.delta);
    assert.equal(endedSpans.length, 0, 'span ended before stream termination');
    if (event.type === 'response.completed') completed = true;
  }
  assert.equal(completed, true);
  assert.ok(pieces.length > 1);
  return pieces;
}

// The shared mock's error marker only rejects the initial HTTP request.
// Supply a 200 SSE response with one data chunk followed by an in-band error.
async function fetchStreamError() {
  const chunk = {
    id: 'chatcmpl-mock-error',
    object: 'chat.completion.chunk',
    model: 'gpt-4o-mini',
    choices: [
      {
        index: 0,
        delta: { role: 'assistant', content: 'partial-stream-text' },
        finish_reason: null,
      },
    ],
  };
  return new Response(
    [chunk, { error: streamError }]
      .map(event => `data: ${JSON.stringify(event)}\n\n`)
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } }
  );
}

function checkStreamMetrics(batches, span, outputChunks) {
  const metrics = batches.flatMap(batch =>
    batch.scopeMetrics.flatMap(scope => scope.metrics)
  );
  const point = (name, unit, errorType) => {
    const matches = metrics.filter(
      metric => metric.descriptor.name === `gen_ai.client.inference.${name}`
    );
    assert.equal(matches.length, 1, name);
    const [metric] = matches;
    assert.equal(metric.descriptor.unit, unit, name);
    assert.equal(metric.dataPoints.length, 1, name);
    const [sample] = metric.dataPoints;
    for (const key of [
      'gen_ai.operation.name',
      'gen_ai.provider.name',
      'gen_ai.request.model',
      'gen_ai.response.model',
    ]) {
      assert.equal(
        sample.attributes[key],
        span.attributes[key],
        `${name}: ${key}`
      );
    }
    assert.equal(sample.attributes['error.type'], errorType, name);
    return sample.value;
  };

  const errorType = span.attributes['error.type'];
  const duration = point('duration', 's', errorType);
  assert.equal(duration.count, 1);
  assert.ok(Number.isFinite(duration.sum) && duration.sum > 0);

  if (outputChunks > 0) {
    const firstChunk = point('time_to_first_chunk', 's');
    assert.equal(firstChunk.count, 1);
    assert.ok(Number.isFinite(firstChunk.sum) && firstChunk.sum >= 0);
    assert.equal(
      firstChunk.sum,
      span.attributes['gen_ai.response.time_to_first_chunk']
    );
    assert.ok(firstChunk.sum <= duration.sum);
  }

  if (outputChunks > 1) {
    const perChunk = point('time_per_output_chunk', 's');
    assert.ok(Number.isFinite(perChunk.sum) && perChunk.sum >= 0);
  }

  for (const direction of ['input', 'output']) {
    const name = `${direction}_tokens`;
    const usage = span.attributes[`gen_ai.usage.${name}`];
    const histogram = point(`operation.${name}`, '{token}', errorType);
    assert.equal(histogram.count, 1, name);
    assert.equal(histogram.sum, usage ?? 0, name);
    if (usage !== undefined) {
      assert.equal(point(`usage.${name}`, '{token}'), usage, name);
    }
  }
}

function checkContentPrivacy(span, batches, outputChunks) {
  // Check span events even though the runner's events list only matches logs.
  assert.deepEqual(span.events, []);
  // The manifest checks the dedicated content attributes for each capture mode.
  const attributes = { ...span.attributes };
  delete attributes['gen_ai.input.messages'];
  delete attributes['gen_ai.output.messages'];
  const descriptors = new Set(
    batches.flatMap(batch =>
      batch.scopeMetrics.flatMap(scope =>
        scope.metrics.map(metric => metric.descriptor)
      )
    )
  );
  const chunks = new Set(outputChunks);
  const telemetry = JSON.stringify(
    {
      attributes,
      name: span.name,
      status: span.status,
      links: span.links,
      resource: span.resource.attributes,
      scope: span.instrumentationScope,
      metrics: batches,
    },
    function (key, value) {
      if (typeof value === 'string') {
        // Short deltas can occur in metric documentation. Match complete
        // descriptions there and search for embedded chunks in other values.
        const description = key === 'description' && descriptors.has(this);
        for (const chunk of chunks) {
          const leaked = description ? value === chunk : value.includes(chunk);
          assert.ok(
            !leaked,
            `unexpected output chunk: ${JSON.stringify(chunk)}`
          );
        }
      }
      return value;
    }
  );
  for (const text of [
    streamingPrompt,
    chatOutput,
    responsesOutput,
    'partial-stream-text',
  ]) {
    assert.ok(!telemetry.includes(text), `unexpected content: ${text}`);
  }
}

async function main(operation) {
  const streaming =
    operation.startsWith('chat-stream') || operation === 'responses-stream';
  const spanProcessor = new ObservedSpanProcessor({
    exporter: new OTLPTraceExporter(),
  });
  const { endedSpans } = spanProcessor;
  const metricExporter = new ObservedMetricExporter();
  const tracing = new TracerProvider({
    spanProcessors: [spanProcessor],
  });
  const metering = new MeterProvider({
    readers: [new PeriodicExportingMetricReader({ exporter: metricExporter })],
  });
  const instrumentation = new OpenAIInstrumentation();
  instrumentation.setTracerProvider(tracing);
  instrumentation.setMeterProvider(metering);
  let outputChunks;
  try {
    const { OpenAI } = require('openai');
    // The runner injects this URL even if the shell defines OPENAI_BASE_URL.
    const mockServer = new URL(process.env.MOCK_SERVER_URL);
    assert.equal(mockServer.protocol, 'http:');
    assert.equal(mockServer.hostname, '127.0.0.1');
    const client = new OpenAI({
      baseURL: new URL('/v1', mockServer).href,
      apiKey: 'test',
      maxRetries: 0,
      ...(operation === 'chat-stream-error' && { fetch: fetchStreamError }),
    });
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
      case 'chat-stream-error':
        outputChunks = await runChatStream(
          client,
          operation,
          model,
          endedSpans
        );
        break;
      case 'responses-stream':
        outputChunks = await runResponsesStream(client, model, endedSpans);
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
    if (streaming) {
      assert.equal(endedSpans.length, 1, 'span must end once before shutdown');
      const failed =
        operation === 'chat-stream-error' ||
        operation === 'chat-stream-request-error';
      assert.equal(
        endedSpans[0].status.code,
        failed ? SpanStatusCode.ERROR : SpanStatusCode.UNSET
      );
    }
  } finally {
    instrumentation.disable();
    await Promise.all([tracing.shutdown(), metering.shutdown()]);
  }
  if (streaming) {
    assert.equal(endedSpans.length, 1, 'span must end exactly once');
    const [span] = endedSpans;
    checkStreamMetrics(metricExporter.batches, span, outputChunks.length);
    checkContentPrivacy(span, metricExporter.batches, outputChunks);
  }
}

main(process.argv[2] ?? '').catch(error => {
  console.error(error);
  process.exitCode = 1;
});

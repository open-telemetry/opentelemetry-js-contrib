/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

// We access through node_modules to allow it to be patched.

import * as path from 'path';

import {
  AwsLambdaInstrumentation,
  AwsLambdaInstrumentationConfig,
  lambdaMaxInitInMilliseconds,
} from '../../src';
import {
  AWS_HANDLER_STREAMING_RESPONSE,
  AWS_HANDLER_STREAMING_SYMBOL,
} from '../../src/instrumentation';
import {
  BatchSpanProcessor,
  InMemorySpanExporter,
  ReadableSpan,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { Context } from 'aws-lambda';
import * as assert from 'assert';
import {
  ATTR_URL_FULL,
  ATTR_EXCEPTION_MESSAGE,
  ATTR_SERVER_ADDRESS,
} from '@opentelemetry/semantic-conventions';
import {
  ATTR_AWS_SQS_QUEUE_URL,
  ATTR_CLOUD_RESOURCE_ID,
  ATTR_FAAS_COLDSTART,
  ATTR_FAAS_INVOCATION_ID,
  ATTR_FAAS_NAME,
  ATTR_FAAS_TRIGGER,
  ATTR_MESSAGING_BATCH_MESSAGE_COUNT,
  ATTR_MESSAGING_DESTINATION_NAME,
  ATTR_MESSAGING_MESSAGE_ID,
  ATTR_MESSAGING_OPERATION_NAME,
  ATTR_MESSAGING_OPERATION_TYPE,
  ATTR_MESSAGING_SYSTEM,
  FAAS_TRIGGER_VALUE_PUBSUB,
  MESSAGING_OPERATION_TYPE_VALUE_PROCESS,
  MESSAGING_SYSTEM_VALUE_AWS_SQS,
} from '../../src/semconv';
import {
  Context as OtelContext,
  context,
  propagation,
  trace,
  SpanContext,
  SpanKind,
  SpanStatusCode,
  TextMapPropagator,
  ROOT_CONTEXT,
  defaultTextMapGetter,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { AWSXRayPropagator } from '@opentelemetry/propagator-aws-xray';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { AWSXRayLambdaPropagator } from '@opentelemetry/propagator-aws-xray-lambda';
import { sqsContextGetter } from '../../src/instrumentation';

const memoryExporter = new InMemorySpanExporter();

const assertSpanSuccess = (span: ReadableSpan) => {
  assert.strictEqual(span.kind, SpanKind.SERVER);
  assert.strictEqual(span.name, 'my_function');
  assert.strictEqual(
    span.attributes[ATTR_FAAS_INVOCATION_ID],
    'aws_request_id'
  );
  assert.strictEqual(span.attributes[ATTR_CLOUD_RESOURCE_ID], 'my_arn');
  assert.strictEqual(span.status.code, SpanStatusCode.UNSET);
  assert.strictEqual(span.status.message, undefined);
};

const assertSpanFailure = (span: ReadableSpan) => {
  assert.strictEqual(span.kind, SpanKind.SERVER);
  assert.strictEqual(span.name, 'my_function');
  assert.strictEqual(
    span.attributes[ATTR_FAAS_INVOCATION_ID],
    'aws_request_id'
  );
  assert.strictEqual(span.attributes[ATTR_CLOUD_RESOURCE_ID], 'my_arn');
  assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
  assert.strictEqual(span.status.message, 'handler error');
  assert.strictEqual(span.events.length, 1);
  assert.strictEqual(
    span.events[0].attributes![ATTR_EXCEPTION_MESSAGE],
    'handler error'
  );
};

const serializeSpanContext = (
  spanContext: SpanContext,
  propagator: TextMapPropagator
): string => {
  let serialized = '';
  propagator.inject(
    trace.setSpan(context.active(), trace.wrapSpanContext(spanContext)),
    {},
    {
      set(carrier: any, key: string, value: string) {
        serialized = value;
      },
    }
  );
  return serialized;
};

describe('lambda handler', () => {
  let instrumentation: AwsLambdaInstrumentation;

  let oldEnv: NodeJS.ProcessEnv;

  const ctx = {
    functionName: 'my_function',
    invokedFunctionArn: 'my_arn',
    awsRequestId: 'aws_request_id',
  } as Context;

  const initializeHandler = (
    handler: string,
    config: AwsLambdaInstrumentationConfig = {}
  ) => {
    process.env._HANDLER = handler;

    context.setGlobalContextManager(new AsyncLocalStorageContextManager());

    const provider = new TracerProvider({
      spanProcessors: [new BatchSpanProcessor({ exporter: memoryExporter })],
    });

    instrumentation = new AwsLambdaInstrumentation(config);
    instrumentation.setTracerProvider(provider);

    return provider;
  };

  const lambdaRequire = (module: string) =>
    require(path.resolve(__dirname, '..', module));

  const sampledAwsSpanContext: SpanContext = {
    traceId: '8a3c60f7d188f8fa79d48a391a778fa6',
    spanId: '0000000000000456',
    traceFlags: 1,
    isRemote: true,
  };
  const sampledAwsHeader = serializeSpanContext(
    sampledAwsSpanContext,
    new AWSXRayPropagator()
  );

  const sampledGenericSpanContext: SpanContext = {
    traceId: '8a3c60f7d188f8fa79d48a391a778faa',
    spanId: '0000000000000460',
    traceFlags: 1,
    isRemote: true,
  };
  const sampledGenericSpan = serializeSpanContext(
    sampledGenericSpanContext,
    new W3CTraceContextPropagator()
  );

  beforeEach(() => {
    oldEnv = { ...process.env };
    process.env.LAMBDA_TASK_ROOT = path.resolve(__dirname, '..');
  });

  afterEach(() => {
    process.env = oldEnv;
    instrumentation.disable();

    memoryExporter.reset();
  });

  describe('async success handler', () => {
    it('should export a valid span', async () => {
      initializeHandler('lambda-test/async.handler');

      const result = await lambdaRequire('lambda-test/async').handler(
        'arg',
        ctx
      );
      assert.strictEqual(result, 'ok');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanSuccess(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });

    it('should record error', async () => {
      initializeHandler('lambda-test/async.error');

      let err: Error;
      try {
        await lambdaRequire('lambda-test/async').error('arg', ctx);
      } catch (e: any) {
        err = e;
      }
      assert.strictEqual(err!.message, 'handler error');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanFailure(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });

    it('should record string error', async () => {
      initializeHandler('lambda-test/async.stringerror');

      let err: string;
      try {
        await lambdaRequire('lambda-test/async').stringerror('arg', ctx);
      } catch (e: any) {
        err = e;
      }
      assert.strictEqual(err!, 'handler error');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assertSpanFailure(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });

    it('context should have parent trace', async () => {
      initializeHandler('lambda-test/async.context');

      const result = await lambdaRequire('lambda-test/async').context(
        'arg',
        ctx
      );
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(span.spanContext().traceId, result);
    });

    it('context should have parent trace', async () => {
      initializeHandler('lambda-test/async.context');

      const result = await lambdaRequire('lambda-test/async').context(
        'arg',
        ctx
      );
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(span.spanContext().traceId, result);
    });
  });

  describe('sync success handler', () => {
    it('should export a valid span', async () => {
      initializeHandler('lambda-test/sync.handler');

      const result = await lambdaRequire('lambda-test/sync').handler(
        'arg',
        ctx
      );
      assert.strictEqual(result, 'ok');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanSuccess(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });

    it('should record coldstart', async () => {
      initializeHandler('lambda-test/sync.handler');

      const handlerModule = lambdaRequire('lambda-test/sync');

      const result1 = await handlerModule.handler('arg', ctx);

      const result2 = await handlerModule.handler('arg', ctx);

      const spans = memoryExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 2);
      const [span1, span2] = spans;

      assert.strictEqual(result1, 'ok');
      assertSpanSuccess(span1);
      assert.strictEqual(span1.parentSpanContext?.spanId, undefined);
      assert.strictEqual(span1.attributes[ATTR_FAAS_COLDSTART], true);

      assert.strictEqual(result2, 'ok');
      assertSpanSuccess(span2);
      assert.strictEqual(span2.parentSpanContext?.spanId, undefined);
      assert.strictEqual(span2.attributes[ATTR_FAAS_COLDSTART], false);
    });

    it('should record coldstart with provisioned concurrency', async () => {
      process.env.AWS_LAMBDA_INITIALIZATION_TYPE = 'provisioned-concurrency';

      initializeHandler('lambda-test/sync.handler');

      const result = await lambdaRequire('lambda-test/sync').handler(
        'arg',
        ctx
      );
      assert.strictEqual(result, 'ok');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanSuccess(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
      assert.strictEqual(span.attributes[ATTR_FAAS_COLDSTART], false);
    });

    it('should record coldstart with proactive initialization', async () => {
      initializeHandler('lambda-test/sync.handler', {
        lambdaStartTime: Date.now() - 2 * lambdaMaxInitInMilliseconds,
      });

      const result = await lambdaRequire('lambda-test/sync').handler(
        'arg',
        ctx
      );
      assert.strictEqual(result, 'ok');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanSuccess(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
      assert.strictEqual(span.attributes[ATTR_FAAS_COLDSTART], false);
    });

    it('should record error', async () => {
      initializeHandler('lambda-test/sync.error');

      let err: Error;
      try {
        await lambdaRequire('lambda-test/sync').error('arg', ctx);
      } catch (e: any) {
        err = e;
      }
      assert.strictEqual(err!.message, 'handler error');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanFailure(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });

    it('should record error in promise rejection', async () => {
      initializeHandler('lambda-test/sync.callbackerror');

      let err: Error;
      try {
        await lambdaRequire('lambda-test/sync').callbackerror('arg', ctx);
      } catch (e: any) {
        err = e;
      }
      assert.strictEqual(err!.message, 'handler error');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanFailure(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });

    it('should record string error', async () => {
      initializeHandler('lambda-test/sync.stringerror');

      let err: string;
      try {
        await lambdaRequire('lambda-test/sync').stringerror('arg', ctx);
      } catch (e: any) {
        err = e;
      }
      assert.strictEqual(err!, 'handler error');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanFailure(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });

    it('context should have parent trace', async () => {
      initializeHandler('lambda-test/sync.context');

      const result = await lambdaRequire('lambda-test/sync').context(
        'arg',
        ctx
      );
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(span.spanContext().traceId, result);
    });

    it('context should have parent trace', async () => {
      initializeHandler('lambda-test/sync.context');

      const result = await lambdaRequire('lambda-test/sync').context(
        'arg',
        ctx
      );
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(span.spanContext().traceId, result);
    });
  });

  it('should record string error in promise rejection', async () => {
    initializeHandler('lambda-test/sync.stringerror');

    let err: string;
    try {
      await lambdaRequire('lambda-test/sync').stringerror('arg', ctx);
    } catch (e: any) {
      err = e;
    }
    assert.strictEqual(err!, 'handler error');
    const spans = memoryExporter.getFinishedSpans();
    const [span] = spans;
    assert.strictEqual(spans.length, 1);
    assertSpanFailure(span);
    assert.strictEqual(span.parentSpanContext?.spanId, undefined);
  });

  describe('callback-based handler (Node.js 22 and lower)', () => {
    beforeEach(() => {
      // Simulate Node.js 22 runtime for backward compatibility testing
      process.env.AWS_EXECUTION_ENV = 'AWS_Lambda_nodejs22.x';
    });

    afterEach(() => {
      delete process.env.AWS_EXECUTION_ENV;
    });

    it('should export a valid span with callback handler', async () => {
      initializeHandler('lambda-test/sync.callbackHandler');

      const result = await new Promise((resolve, reject) => {
        lambdaRequire('lambda-test/sync').callbackHandler(
          'arg',
          ctx,
          (err: Error, res: any) => {
            if (err) {
              reject(err);
            } else {
              resolve(res);
            }
          }
        );
      });
      assert.strictEqual(result, 'ok');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanSuccess(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });

    it('should record error with callback handler', async () => {
      initializeHandler('lambda-test/sync.callbackError');

      let err: Error;
      try {
        await new Promise((resolve, reject) => {
          lambdaRequire('lambda-test/sync').callbackError(
            'arg',
            ctx,
            (error: Error, _res: any) => {
              if (error) {
                reject(error);
              } else {
                resolve({});
              }
            }
          );
        });
      } catch (e: any) {
        err = e;
      }
      assert.strictEqual(err!.message, 'handler error');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanFailure(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });

    it('gives handlers without a callback a two-parameter wrapper', () => {
      initializeHandler('lambda-test/sync.handler');
      const handler = lambdaRequire('lambda-test/sync').handler;
      assert.strictEqual(handler.name, 'patchedHandlerWithoutCallback');
      assert.strictEqual(handler.length, 2);
    });

    it('keeps the three-parameter wrapper for callback handlers', () => {
      initializeHandler('lambda-test/sync.callbackHandler');
      const handler = lambdaRequire('lambda-test/sync').callbackHandler;
      assert.strictEqual(handler.name, 'patchedHandlerWithCallback');
      assert.strictEqual(handler.length, 3);
    });

    it('passes the callback to a handler that reads it without declaring it', async () => {
      initializeHandler('lambda-test/sync.restCallbackHandler');
      const handler = lambdaRequire('lambda-test/sync').restCallbackHandler;
      assert.strictEqual(handler.length, 2);

      const result = await new Promise((resolve, reject) => {
        handler('arg', ctx, (err: Error, res: any) =>
          err ? reject(err) : resolve(res)
        );
      });
      assert.strictEqual(result, 'ok');
      const spans = memoryExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 1);
      assertSpanSuccess(spans[0]);
    });

    it('context should have parent trace with callback handler', async () => {
      initializeHandler('lambda-test/sync.callbackContext');

      const result = await new Promise((resolve, reject) => {
        lambdaRequire('lambda-test/sync').callbackContext(
          'arg',
          ctx,
          (err: Error, res: any) => {
            if (err) {
              reject(err);
            } else {
              resolve(res);
            }
          }
        );
      });
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(span.spanContext().traceId, result);
    });
  });

  describe('with remote parent', () => {
    beforeEach(() => {
      propagation.disable();
    });

    it('uses globally registered propagator', async () => {
      propagation.setGlobalPropagator(new AWSXRayPropagator());
      initializeHandler('lambda-test/async.handler');

      const proxyEvent = {
        headers: {
          'x-amzn-trace-id': sampledAwsHeader,
        },
      };

      const result = await lambdaRequire('lambda-test/async').handler(
        proxyEvent,
        ctx
      );
      assert.strictEqual(result, 'ok');
      const spans = memoryExporter.getFinishedSpans();

      assert.strictEqual(spans.length, 1);
      assert.equal(
        spans[0].spanContext().traceId,
        sampledAwsSpanContext.traceId
      );
      assert.equal(
        spans[0].parentSpanContext?.spanId,
        sampledAwsSpanContext.spanId
      );
    });

    it('can extract context from lambda context env variable using a global propagator', async () => {
      process.env['_X_AMZN_TRACE_ID'] = sampledAwsHeader;
      propagation.setGlobalPropagator(new AWSXRayLambdaPropagator());
      initializeHandler('lambda-test/async.handler');

      const result = await lambdaRequire('lambda-test/async').handler(
        'arg',
        ctx
      );

      assert.strictEqual(result, 'ok');
      const spans = memoryExporter.getFinishedSpans();

      assert.strictEqual(spans.length, 1);
      assert.equal(
        spans[0].spanContext().traceId,
        sampledAwsSpanContext.traceId
      );
      assert.equal(
        spans[0].parentSpanContext?.spanId,
        sampledAwsSpanContext.spanId
      );
    });

    it('used custom eventContextExtractor over global propagator if defined', async () => {
      propagation.setGlobalPropagator(new W3CTraceContextPropagator());
      const customExtractor = (event: any): OtelContext => {
        const propagator = new AWSXRayPropagator();
        return propagator.extract(
          context.active(),
          event.contextCarrier,
          defaultTextMapGetter
        );
      };

      initializeHandler('lambda-test/async.handler', {
        eventContextExtractor: customExtractor,
      });

      const otherEvent = {
        contextCarrier: {
          traceparent: sampledGenericSpan,
          'x-amzn-trace-id': sampledAwsHeader,
        },
      };

      const result = await lambdaRequire('lambda-test/async').handler(
        otherEvent,
        ctx
      );

      assert.strictEqual(result, 'ok');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanSuccess(span);
      assert.strictEqual(
        span.spanContext().traceId,
        sampledAwsSpanContext.traceId
      );
      assert.strictEqual(
        span.parentSpanContext?.spanId,
        sampledAwsSpanContext.spanId
      );
    });

    it('creates trace from ROOT_CONTEXT eventContextExtractor is provided, and no custom context is found', async () => {
      const customExtractor = (event: any): OtelContext => {
        if (!event.contextCarrier) {
          return ROOT_CONTEXT;
        }

        return propagation.extract(context.active(), event.contextCarrier);
      };

      const provider = initializeHandler('lambda-test/async.handler', {
        eventContextExtractor: customExtractor,
      });

      const testSpan = provider.getTracer('test').startSpan('random_span');
      await context.with(
        trace.setSpan(context.active(), testSpan),
        async () => {
          await lambdaRequire('lambda-test/async').handler(
            { message: 'event with no context' },
            ctx
          );
        }
      );

      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });
  });

  describe('hooks', () => {
    describe('requestHook', () => {
      it('sync - success', async () => {
        initializeHandler('lambda-test/async.handler', {
          requestHook: (span, { context }) => {
            span.setAttribute(ATTR_FAAS_NAME, context.functionName);
          },
        });

        await lambdaRequire('lambda-test/async').handler('arg', ctx);
        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assert.strictEqual(spans.length, 1);
        assert.strictEqual(span.attributes[ATTR_FAAS_NAME], ctx.functionName);
        assertSpanSuccess(span);
      });
    });

    describe('responseHook', () => {
      const RES_ATTR = 'test.res';
      const ERR_ATTR = 'test.error';

      const config: AwsLambdaInstrumentationConfig = {
        responseHook: (span, { err, res }) => {
          if (err)
            span.setAttribute(
              ERR_ATTR,
              typeof err === 'string' ? err : err.message
            );
          if (res)
            span.setAttribute(
              RES_ATTR,
              typeof res === 'string' ? res : JSON.stringify(res)
            );
        },
      };
      it('async - success', async () => {
        initializeHandler('lambda-test/async.handler', config);

        const res = await lambdaRequire('lambda-test/async').handler(
          'arg',
          ctx
        );
        const [span] = memoryExporter.getFinishedSpans();
        assert.strictEqual(span.attributes[RES_ATTR], res);
      });

      it('async - error', async () => {
        initializeHandler('lambda-test/async.error', config);

        let err: Error;
        try {
          await lambdaRequire('lambda-test/async').error('arg', ctx);
        } catch (e: any) {
          err = e;
        }
        const [span] = memoryExporter.getFinishedSpans();
        assert.strictEqual(span.attributes[ERR_ATTR], err!.message);
      });

      it('sync - success', async () => {
        initializeHandler('lambda-test/sync.handler', config);

        const result = await lambdaRequire('lambda-test/sync').handler(
          'arg',
          ctx
        );
        const [span] = memoryExporter.getFinishedSpans();
        assert.strictEqual(span.attributes[RES_ATTR], result);
      });

      it('sync - error', async () => {
        initializeHandler('lambda-test/sync.error', config);

        let err: Error;
        try {
          await lambdaRequire('lambda-test/sync').error('arg', ctx);
        } catch (e: any) {
          err = e;
        }
        const [span] = memoryExporter.getFinishedSpans();
        assert.strictEqual(span.attributes[ERR_ATTR], err!.message);
      });

      it('sync - error with promise rejection', async () => {
        initializeHandler('lambda-test/sync.callbackerror', config);

        let error: Error;
        try {
          await lambdaRequire('lambda-test/sync').callbackerror('arg', ctx);
        } catch (e: any) {
          error = e;
        }
        const [span] = memoryExporter.getFinishedSpans();
        assert.strictEqual(span.attributes[ERR_ATTR], error!.message);
      });
    });

    describe('.cjs lambda bundle', () => {
      it('should export a valid span', async () => {
        initializeHandler('lambda-test/commonjs.handler');
        const result = await lambdaRequire('lambda-test/commonjs.cjs').handler(
          'arg',
          ctx
        );
        assert.strictEqual(result, 'ok');
        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assert.strictEqual(spans.length, 1);
        assertSpanSuccess(span);
        assert.strictEqual(span.parentSpanContext?.spanId, undefined);
      });
    });
  });

  describe('custom handler', () => {
    it('prioritizes instrumenting the handler specified on the config over the handler implied from the _HANDLER env var', async () => {
      initializeHandler('not-a-real-handler', {
        lambdaHandler: 'lambda-test/async.handler',
      });

      const otherEvent = {};
      const result = await lambdaRequire('lambda-test/async').handler(
        otherEvent,
        ctx
      );

      assert.strictEqual(result, 'ok');
      const spans = memoryExporter.getFinishedSpans();
      const [span] = spans;
      assert.strictEqual(spans.length, 1);
      assertSpanSuccess(span);
      assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    });
  });

  describe('url parsing', () => {
    it('pulls url from api gateway rest events', async () => {
      initializeHandler('lambda-test/sync.handler');
      const event = {
        path: '/lambda/test/path',
        headers: {
          Host: 'www.example.com',
          'X-Forwarded-Proto': 'http',
          'X-Forwarded-Port': 1234,
        },
        queryStringParameters: {
          key: 'value',
          key2: 'value2',
        },
      };

      await lambdaRequire('lambda-test/sync').handler(event, ctx);
      const [span] = memoryExporter.getFinishedSpans();
      assert.ok(
        span.attributes[ATTR_URL_FULL] ===
          'http://www.example.com:1234/lambda/test/path?key=value&key2=value2' ||
          span.attributes[ATTR_URL_FULL] ===
            'http://www.example.com:1234/lambda/test/path?key2=value2&key=value'
      );
    });
    it('pulls url from api gateway http events', async () => {
      initializeHandler('lambda-test/sync.handler');
      const event = {
        rawPath: '/lambda/test/path',
        headers: {
          host: 'www.example.com',
          'x-forwarded-proto': 'http',
          'x-forwarded-port': 1234,
        },
        queryStringParameters: {
          key: 'value',
        },
      };

      await lambdaRequire('lambda-test/sync').handler(event, ctx);
      const [span] = memoryExporter.getFinishedSpans();
      assert.strictEqual(
        span.attributes[ATTR_URL_FULL],
        'http://www.example.com:1234/lambda/test/path?key=value'
      );
    });
    it('redacts sensitive query string values', async () => {
      initializeHandler('lambda-test/sync.handler');
      const event = {
        rawPath: '/lambda/test/path',
        headers: {
          host: 'www.example.com',
          'x-forwarded-proto': 'https',
        },
        queryStringParameters: {
          sig: 'secret',
          'X-Amz-Signature': 'secret',
          key: 'value',
        },
      };

      await lambdaRequire('lambda-test/sync').handler(event, ctx);
      const [span] = memoryExporter.getFinishedSpans();
      assert.strictEqual(
        span.attributes[ATTR_URL_FULL],
        'https://www.example.com/lambda/test/path?sig=REDACTED&X-Amz-Signature=REDACTED&key=value'
      );
    });
  });

  describe('streaming handlers', () => {
    const createMockResponseStream = () => {
      const writeCalls: any[] = [];

      return {
        write: (data: any) => {
          writeCalls.push(data);
        },
        end: () => {},
        getWriteCalls: () => writeCalls,
      };
    };

    describe('async streaming handler success', () => {
      it('should export a valid span', async () => {
        initializeHandler('lambda-test/streaming.handler');

        const responseStream = createMockResponseStream();
        const result = await lambdaRequire('lambda-test/streaming').handler(
          'arg',
          responseStream,
          ctx
        );
        assert.strictEqual(result, 'stream-ok');

        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assert.strictEqual(spans.length, 1);
        assertSpanSuccess(span);
        assert.strictEqual(span.parentSpanContext?.spanId, undefined);
      });

      it('should validate write() receives expected inputs from handler', async () => {
        initializeHandler('lambda-test/streaming.handler');

        const responseStream = createMockResponseStream();
        const result = await lambdaRequire('lambda-test/streaming').handler(
          'arg',
          responseStream,
          ctx
        );

        assert.strictEqual(result, 'stream-ok');
        const writeCalls = responseStream.getWriteCalls();
        assert.strictEqual(writeCalls.length, 1);
        assert.strictEqual(writeCalls[0], '{"message": "ok"}');
      });

      it('should record coldstart for streaming handlers', async () => {
        initializeHandler('lambda-test/streaming.handler');

        const handlerModule = lambdaRequire('lambda-test/streaming');
        const responseStream1 = createMockResponseStream();
        const responseStream2 = createMockResponseStream();

        const result1 = await handlerModule.handler(
          'arg',
          responseStream1,
          ctx
        );
        const result2 = await handlerModule.handler(
          'arg',
          responseStream2,
          ctx
        );

        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 2);
        const [span1, span2] = spans;

        assert.strictEqual(result1, 'stream-ok');
        assertSpanSuccess(span1);
        assert.strictEqual(span1.parentSpanContext?.spanId, undefined);
        assert.strictEqual(span1.attributes[ATTR_FAAS_COLDSTART], true);

        assert.strictEqual(result2, 'stream-ok');
        assertSpanSuccess(span2);
        assert.strictEqual(span2.parentSpanContext?.spanId, undefined);
        assert.strictEqual(span2.attributes[ATTR_FAAS_COLDSTART], false);
      });

      it('context should have parent trace', async () => {
        initializeHandler('lambda-test/streaming.context');

        const responseStream = createMockResponseStream();
        const result = await lambdaRequire('lambda-test/streaming').context(
          'arg',
          responseStream,
          ctx
        );

        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assert.strictEqual(span.spanContext().traceId, result);
      });
    });

    describe('streaming handler errors', () => {
      it('should record error', async () => {
        initializeHandler('lambda-test/streaming.error');

        let err: Error;
        try {
          const responseStream = createMockResponseStream();
          await lambdaRequire('lambda-test/streaming').error(
            'arg',
            responseStream,
            ctx
          );
        } catch (e: any) {
          err = e;
        }
        assert.strictEqual(err!.message, 'handler error');

        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assert.strictEqual(spans.length, 1);
        assertSpanFailure(span);
        assert.strictEqual(span.parentSpanContext?.spanId, undefined);
      });

      it('should record string error', async () => {
        initializeHandler('lambda-test/streaming.stringerror');

        let err: string;
        try {
          const responseStream = createMockResponseStream();
          await lambdaRequire('lambda-test/streaming').stringerror(
            'arg',
            responseStream,
            ctx
          );
        } catch (e: any) {
          err = e;
        }
        assert.strictEqual(err!, 'handler error');

        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assertSpanFailure(span);
        assert.strictEqual(span.parentSpanContext?.spanId, undefined);
      });

      it('should record error after writing to stream', async () => {
        initializeHandler('lambda-test/streaming.errorAfterWrite');

        let err: Error;
        try {
          const responseStream = createMockResponseStream();
          await lambdaRequire('lambda-test/streaming').errorAfterWrite(
            'arg',
            responseStream,
            ctx
          );
        } catch (e: any) {
          err = e;
        }
        assert.strictEqual(err!.message, 'handler error after write');
        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assert.strictEqual(spans.length, 1);
        assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
        assert.strictEqual(span.status.message, 'handler error after write');
      });

      it('should record promise rejection error', async () => {
        initializeHandler('lambda-test/streaming.promiseReject');

        let err: Error;
        try {
          const responseStream = createMockResponseStream();
          await lambdaRequire('lambda-test/streaming').promiseReject(
            'arg',
            responseStream,
            ctx
          );
        } catch (e: any) {
          err = e;
        }
        assert.strictEqual(err!.message, 'promise rejection error');
        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assert.strictEqual(spans.length, 1);
        assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
        assert.strictEqual(span.status.message, 'promise rejection error');
      });
    });

    describe('sync streaming handler', () => {
      it('should export a valid span for sync streaming handler', async () => {
        initializeHandler('lambda-test/streaming.syncHandler');

        const responseStream = createMockResponseStream();
        const result = await lambdaRequire('lambda-test/streaming').syncHandler(
          'arg',
          responseStream,
          ctx
        );
        assert.strictEqual(result, 'sync-ok');

        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assert.strictEqual(spans.length, 1);
        assertSpanSuccess(span);
        assert.strictEqual(span.parentSpanContext?.spanId, undefined);
      });
    });

    describe('streaming handler with remote parent', () => {
      beforeEach(() => {
        propagation.disable();
      });

      it('uses globally registered propagator with streaming handler', async () => {
        propagation.setGlobalPropagator(new AWSXRayPropagator());
        initializeHandler('lambda-test/streaming.handler');

        const proxyEvent = {
          headers: {
            'x-amzn-trace-id': sampledAwsHeader,
          },
        };

        const responseStream = createMockResponseStream();
        const result = await lambdaRequire('lambda-test/streaming').handler(
          proxyEvent,
          responseStream,
          ctx
        );
        assert.strictEqual(result, 'stream-ok');

        const spans = memoryExporter.getFinishedSpans();

        assert.strictEqual(spans.length, 1);
        assert.equal(
          spans[0].spanContext().traceId,
          sampledAwsSpanContext.traceId
        );
        assert.equal(
          spans[0].parentSpanContext?.spanId,
          sampledAwsSpanContext.spanId
        );
      });

      it('uses custom eventContextExtractor with streaming handler', async () => {
        propagation.setGlobalPropagator(new W3CTraceContextPropagator());
        const customExtractor = (event: any): OtelContext => {
          const propagator = new AWSXRayPropagator();
          return propagator.extract(
            context.active(),
            event.contextCarrier,
            defaultTextMapGetter
          );
        };

        initializeHandler('lambda-test/streaming.handler', {
          eventContextExtractor: customExtractor,
        });

        const otherEvent = {
          contextCarrier: {
            traceparent: sampledGenericSpan,
            'x-amzn-trace-id': sampledAwsHeader,
          },
        };

        const responseStream = createMockResponseStream();
        const result = await lambdaRequire('lambda-test/streaming').handler(
          otherEvent,
          responseStream,
          ctx
        );

        assert.strictEqual(result, 'stream-ok');

        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assert.strictEqual(spans.length, 1);
        assertSpanSuccess(span);
        assert.strictEqual(
          span.spanContext().traceId,
          sampledAwsSpanContext.traceId
        );
        assert.strictEqual(
          span.parentSpanContext?.spanId,
          sampledAwsSpanContext.spanId
        );
      });
    });

    describe('streaming handler hooks', () => {
      describe('requestHook with streaming', () => {
        it('should apply requestHook to streaming handler', async () => {
          initializeHandler('lambda-test/streaming.handler', {
            requestHook: (span, { context }) => {
              span.setAttribute(ATTR_FAAS_NAME, context.functionName);
            },
          });

          const responseStream = createMockResponseStream();
          await lambdaRequire('lambda-test/streaming').handler(
            'arg',
            responseStream,
            ctx
          );

          const spans = memoryExporter.getFinishedSpans();
          const [span] = spans;
          assert.strictEqual(spans.length, 1);
          assert.strictEqual(span.attributes[ATTR_FAAS_NAME], ctx.functionName);
          assertSpanSuccess(span);
        });
      });

      describe('responseHook with streaming', () => {
        const RES_ATTR = 'test.res';
        const ERR_ATTR = 'test.error';

        const config: AwsLambdaInstrumentationConfig = {
          responseHook: (span, { err, res }) => {
            if (err)
              span.setAttribute(
                ERR_ATTR,
                typeof err === 'string' ? err : err.message
              );
            if (res)
              span.setAttribute(
                RES_ATTR,
                typeof res === 'string' ? res : JSON.stringify(res)
              );
          },
        };

        it('streaming - success', async () => {
          initializeHandler('lambda-test/streaming.handler', config);

          const responseStream = createMockResponseStream();
          const res = await lambdaRequire('lambda-test/streaming').handler(
            'arg',
            responseStream,
            ctx
          );

          const [span] = memoryExporter.getFinishedSpans();
          assert.strictEqual(span.attributes[RES_ATTR], res);
        });

        it('streaming - error', async () => {
          initializeHandler('lambda-test/streaming.error', config);

          let err: Error;
          try {
            const responseStream = createMockResponseStream();
            await lambdaRequire('lambda-test/streaming').error(
              'arg',
              responseStream,
              ctx
            );
          } catch (e: any) {
            err = e;
          }
          const [span] = memoryExporter.getFinishedSpans();
          assert.strictEqual(span.attributes[ERR_ATTR], err!.message);
        });

        it('streaming - string error', async () => {
          initializeHandler('lambda-test/streaming.stringerror', config);

          let err: string;
          try {
            const responseStream = createMockResponseStream();
            await lambdaRequire('lambda-test/streaming').stringerror(
              'arg',
              responseStream,
              ctx
            );
          } catch (e: any) {
            err = e;
          }
          const [span] = memoryExporter.getFinishedSpans();
          assert.strictEqual(span.attributes[ERR_ATTR], err!);
        });
      });
    });

    describe('symbol preservation', () => {
      it('should preserve AWS_HANDLER_STREAMING_SYMBOL on streaming handlers', async () => {
        initializeHandler('lambda-test/streaming.handler');

        const handlerModule = lambdaRequire('lambda-test/streaming');
        const handler = handlerModule.handler;

        assert.strictEqual(
          handler[AWS_HANDLER_STREAMING_SYMBOL],
          AWS_HANDLER_STREAMING_RESPONSE,
          'AWS_HANDLER_STREAMING_SYMBOL should be preserved after instrumentation'
        );
      });

      it('should preserve high water mark symbol on streaming handlers', async () => {
        initializeHandler(
          'lambda-test/streaming.handlerWithCustomHighWaterMark'
        );

        const handlerModule = lambdaRequire('lambda-test/streaming');
        const handler = handlerModule.handlerWithCustomHighWaterMark;

        assert.strictEqual(
          handler[handlerModule.HIGH_WATER_MARK_SYMBOL],
          32768,
          'highWaterMark symbol should be preserved after instrumentation'
        );
      });
    });
  });

  describe('sqs context propagation (default: AWSTraceHeader)', () => {
    it('creates process span with span link (sync handler)', async () => {
      initializeHandler('lambda-test/sync.handler');
      const sqsEvent = {
        Records: [
          {
            messageId: 'msg-001',
            attributes: {
              AWSTraceHeader: sampledAwsHeader,
              ApproximateReceiveCount: '1',
              SentTimestamp: '1234567890',
              SenderId: 'sender',
              ApproximateFirstReceiveTimestamp: '1234567890',
            },
            eventSource: 'aws:sqs',
            eventSourceARN: 'arn:aws:sqs:eu-central-1:783764587482:test-queue',
          },
        ],
      };

      await lambdaRequire('lambda-test/sync').handler(sqsEvent, ctx);
      const spans = memoryExporter.getFinishedSpans();

      assert.strictEqual(spans.length, 2);
      const [processSpan, invocationSpan] = spans;

      assert.strictEqual(
        processSpan.parentSpanContext?.traceId,
        invocationSpan.spanContext().traceId
      );
      assert.strictEqual(
        processSpan.parentSpanContext?.spanId,
        invocationSpan.spanContext().spanId
      );
      assert.strictEqual(
        processSpan.links[0]?.context.traceId,
        sampledAwsSpanContext.traceId
      );
      assert.strictEqual(
        processSpan.links[0]?.context.spanId,
        sampledAwsSpanContext.spanId
      );

      assert.strictEqual(
        processSpan.links[0]?.attributes?.[ATTR_MESSAGING_MESSAGE_ID],
        'msg-001'
      );
      assert.strictEqual(processSpan.kind, SpanKind.CONSUMER);
      assert.strictEqual(processSpan.name, 'process test-queue');
      assert.strictEqual(
        processSpan.attributes[ATTR_FAAS_TRIGGER],
        FAAS_TRIGGER_VALUE_PUBSUB
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_OPERATION_NAME],
        'process'
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_OPERATION_TYPE],
        MESSAGING_OPERATION_TYPE_VALUE_PROCESS
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_SYSTEM],
        MESSAGING_SYSTEM_VALUE_AWS_SQS
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_DESTINATION_NAME],
        'test-queue'
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_SERVER_ADDRESS],
        'sqs.eu-central-1.amazonaws.com'
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_AWS_SQS_QUEUE_URL],
        'https://sqs.eu-central-1.amazonaws.com/783764587482/test-queue'
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_BATCH_MESSAGE_COUNT],
        undefined
      );
      assert.strictEqual(
        invocationSpan.attributes[ATTR_FAAS_TRIGGER],
        FAAS_TRIGGER_VALUE_PUBSUB
      );
    });

    it('creates process span with span link (async handler)', async () => {
      initializeHandler('lambda-test/async.handler');
      const sqsEvent = {
        Records: [
          {
            messageId: 'msg-001',
            attributes: {
              AWSTraceHeader: sampledAwsHeader,
              ApproximateReceiveCount: '1',
              SentTimestamp: '1234567890',
              SenderId: 'sender',
              ApproximateFirstReceiveTimestamp: '1234567890',
            },
            eventSource: 'aws:sqs',
            eventSourceARN: 'arn:aws:sqs:eu-central-1:783764587482:test-queue',
          },
        ],
      };

      await lambdaRequire('lambda-test/async').handler(sqsEvent, ctx);
      const spans = memoryExporter.getFinishedSpans();

      assert.strictEqual(spans.length, 2);
      const [processSpan, invocationSpan] = spans;

      assert.strictEqual(
        processSpan.parentSpanContext?.traceId,
        invocationSpan.spanContext().traceId
      );
      assert.strictEqual(
        processSpan.parentSpanContext?.spanId,
        invocationSpan.spanContext().spanId
      );
      assert.strictEqual(
        processSpan.links[0]?.context.traceId,
        sampledAwsSpanContext.traceId
      );
      assert.strictEqual(
        processSpan.links[0]?.context.spanId,
        sampledAwsSpanContext.spanId
      );

      assert.strictEqual(
        processSpan.links[0]?.attributes?.[ATTR_MESSAGING_MESSAGE_ID],
        'msg-001'
      );
      assert.strictEqual(processSpan.kind, SpanKind.CONSUMER);
      assert.strictEqual(processSpan.name, 'process test-queue');
      assert.strictEqual(
        processSpan.attributes[ATTR_FAAS_TRIGGER],
        FAAS_TRIGGER_VALUE_PUBSUB
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_OPERATION_NAME],
        'process'
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_OPERATION_TYPE],
        MESSAGING_OPERATION_TYPE_VALUE_PROCESS
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_SYSTEM],
        MESSAGING_SYSTEM_VALUE_AWS_SQS
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_DESTINATION_NAME],
        'test-queue'
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_SERVER_ADDRESS],
        'sqs.eu-central-1.amazonaws.com'
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_AWS_SQS_QUEUE_URL],
        'https://sqs.eu-central-1.amazonaws.com/783764587482/test-queue'
      );
      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_BATCH_MESSAGE_COUNT],
        undefined
      );
      assert.strictEqual(
        invocationSpan.attributes[ATTR_FAAS_TRIGGER],
        FAAS_TRIGGER_VALUE_PUBSUB
      );
    });

    it('sets batch message count attribute for events with more than 1 record', async () => {
      initializeHandler('lambda-test/async.handler');
      const sqsEvent = {
        Records: [
          {
            messageId: 'msg-001',
            attributes: {
              AWSTraceHeader: sampledAwsHeader,
              ApproximateReceiveCount: '1',
              SentTimestamp: '1234567890',
              SenderId: 'sender',
              ApproximateFirstReceiveTimestamp: '1234567890',
            },
            eventSource: 'aws:sqs',
            eventSourceARN: 'arn:aws:sqs:eu-central-1:783764587482:test-queue',
          },
          {
            messageId: 'msg-002',
            attributes: {
              AWSTraceHeader: sampledAwsHeader,
              ApproximateReceiveCount: '1',
              SentTimestamp: '1234567890',
              SenderId: 'sender',
              ApproximateFirstReceiveTimestamp: '1234567890',
            },
            eventSource: 'aws:sqs',
            eventSourceARN: 'arn:aws:sqs:eu-central-1:783764587482:test-queue',
          },
        ],
      };

      await lambdaRequire('lambda-test/async').handler(sqsEvent, ctx);
      const spans = memoryExporter.getFinishedSpans();

      assert.strictEqual(spans.length, 2);
      const [processSpan] = spans;

      assert.strictEqual(
        processSpan.attributes[ATTR_MESSAGING_BATCH_MESSAGE_COUNT],
        2
      );
      assert.strictEqual(processSpan.links.length, 2);
      assert.strictEqual(
        processSpan.links[0]?.attributes?.[ATTR_MESSAGING_MESSAGE_ID],
        'msg-001'
      );
      assert.strictEqual(
        processSpan.links[1]?.attributes?.[ATTR_MESSAGING_MESSAGE_ID],
        'msg-002'
      );
    });
  });

  describe('sqs context propagation (experimental: messageAttributes)', () => {
    it('creates process span with span link (sync handler)', async () => {
      initializeHandler('lambda-test/sync.handler', {
        useGlobalPropagatorForSqsExtraction: true,
      });
      const producerTraceId = '1df415edd0ad7f83e573f6504381dcec';
      const producerSpanId = '83b7424a259945cb';
      const sqsEvent = {
        Records: [
          {
            messageAttributes: {
              traceparent: {
                stringValue: `00-${producerTraceId}-${producerSpanId}-01`,
                dataType: 'String',
              },
            },
            eventSource: 'aws:sqs',
            eventSourceARN: 'arn:aws:sqs:eu-central-1:783764587482:test-queue',
          },
        ],
      };

      await lambdaRequire('lambda-test/sync').handler(sqsEvent, ctx);
      const spans = memoryExporter.getFinishedSpans();

      assert.strictEqual(spans.length, 2);
      assert.strictEqual(
        spans[0].parentSpanContext?.traceId,
        spans[1].spanContext().traceId
      );
      assert.strictEqual(
        spans[0].parentSpanContext?.spanId,
        spans[1].spanContext().spanId
      );
      assert.strictEqual(spans[0].links[0]?.context.traceId, producerTraceId);
      assert.strictEqual(spans[0].links[0].context.spanId, producerSpanId);
    });

    it('creates process span with span link (async handler)', async () => {
      initializeHandler('lambda-test/async.handler', {
        useGlobalPropagatorForSqsExtraction: true,
      });
      const producerTraceId = '1df415edd0ad7f83e573f6504381dcec';
      const producerSpanId = '83b7424a259945cb';
      const sqsEvent = {
        Records: [
          {
            messageAttributes: {
              traceparent: {
                stringValue: `00-${producerTraceId}-${producerSpanId}-01`,
                dataType: 'String',
              },
            },
            eventSource: 'aws:sqs',
            eventSourceARN: 'arn:aws:sqs:eu-central-1:783764587482:test-queue',
          },
        ],
      };

      await lambdaRequire('lambda-test/async').handler(sqsEvent, ctx);
      const spans = memoryExporter.getFinishedSpans();

      assert.strictEqual(spans.length, 2);
      assert.strictEqual(
        spans[0].parentSpanContext?.traceId,
        spans[1].spanContext().traceId
      );
      assert.strictEqual(
        spans[0].parentSpanContext?.spanId,
        spans[1].spanContext().spanId
      );
      assert.strictEqual(spans[0].links[0]?.context.traceId, producerTraceId);
      assert.strictEqual(spans[0].links[0].context.spanId, producerSpanId);
    });
  });

  describe('sqsContextGetter', () => {
    it('returns the keys for a given message attributes carrier', () => {
      const carrier = {
        'x-amzn-trace-id': {
          stringValue: 'dummy',
          stringListValues: [],
          binaryListValues: [],
          dataType: 'String',
        },
        traceparent: {
          stringValue: 'dummy',
          stringListValues: [],
          binaryListValues: [],
          dataType: 'String',
        },
      };

      const keys = sqsContextGetter.keys(carrier);
      assert.deepEqual(keys, ['x-amzn-trace-id', 'traceparent']);
    });

    it('returns empty array for null or undefined carrier', () => {
      const keysNull = sqsContextGetter.keys(null);
      const keysUndefined = sqsContextGetter.keys(undefined);
      assert.deepEqual(keysNull, []);
      assert.deepEqual(keysUndefined, []);
    });
  });
});

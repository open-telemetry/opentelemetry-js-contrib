/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  SpanStatusCode,
  context,
  SpanKind,
  SpanStatus,
  trace,
  Span,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import * as testUtils from '@opentelemetry/contrib-test-utils';
import {
  InMemorySpanExporter,
  ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as assert from 'assert';
import * as sinon from 'sinon';
import * as ioredisTypes from 'ioredis';
import { IORedisInstrumentation } from '../src';
import {
  IORedisInstrumentationConfig,
  DbStatementSerializer,
  IORedisRequestHookInformation,
} from '../src/types';
import {
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_SYSTEM_NAME,
  ATTR_EXCEPTION_MESSAGE,
  ATTR_EXCEPTION_STACKTRACE,
  ATTR_EXCEPTION_TYPE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
} from '@opentelemetry/semantic-conventions';
import { DB_SYSTEM_NAME_VALUE_REDIS } from '../src/semconv';

const memoryExporter = new InMemorySpanExporter();

const CONFIG = {
  host: process.env.OPENTELEMETRY_REDIS_HOST || 'localhost',
  port: parseInt(process.env.OPENTELEMETRY_REDIS_PORT || '63790', 10),
};

const REDIS_URL = `redis://${CONFIG.host}:${CONFIG.port}`;

const DEFAULT_STABLE_ATTRIBUTES = {
  [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_REDIS,
  [ATTR_SERVER_ADDRESS]: CONFIG.host,
  [ATTR_SERVER_PORT]: CONFIG.port,
};

const unsetStatus: SpanStatus = {
  code: SpanStatusCode.UNSET,
};

const predictableStackTrace =
  '-- Stack trace replaced by test to predictable value -- ';
const sanitizeEventForAssertion = (span: ReadableSpan) => {
  span.events.forEach(e => {
    // stack trace includes data such as /user/{userName}/repos/{projectName}
    if (e.attributes?.[ATTR_EXCEPTION_STACKTRACE]) {
      e.attributes[ATTR_EXCEPTION_STACKTRACE] = predictableStackTrace;
    }

    // since time will change on each test invocation, it is being replaced to predicable value
    e.time = [0, 0];
  });
};

describe('command completion', () => {
  function traceCommand() {
    const span = {
      recordException: sinon.spy(),
      setStatus: sinon.spy(),
      end: sinon.spy(),
    };
    const responseHook = sinon.spy();
    const testInstrumentation = new IORedisInstrumentation({
      enabled: false,
      requireParentSpan: false,
      responseHook,
    });
    testInstrumentation.setTracerProvider({
      getTracer: () => ({ startSpan: () => span }),
    } as unknown as TracerProvider);

    const originalResolve = sinon.spy();
    const originalReject = sinon.spy();
    const command = {
      name: 'get',
      args: ['test-key'],
      resolve: originalResolve,
      reject: originalReject,
    } as unknown as ioredisTypes.Command;
    const result = Promise.resolve();
    const originalSendCommand = sinon.stub().returns(result);
    const tracedSendCommand = (
      testInstrumentation as unknown as {
        _traceSendCommand(
          original: (...args: unknown[]) => unknown
        ): (
          this: { options: { host: string; port: number } },
          cmd: ioredisTypes.Command
        ) => unknown;
      }
    )._traceSendCommand(originalSendCommand);

    assert.strictEqual(
      tracedSendCommand.call(
        { options: { host: 'localhost', port: 6379 } },
        command
      ),
      result
    );

    return { command, span, responseHook, originalResolve, originalReject };
  }

  it('completes the span once when the command rejects first', () => {
    const { command, span, responseHook, originalResolve, originalReject } =
      traceCommand();
    const timeoutError = new Error('Command timed out');
    const connectionError = new Error('Connection is closed');
    const lateResult = 'late result';
    command.reject(timeoutError);
    command.resolve(lateResult);
    command.reject(connectionError);

    assert.strictEqual(responseHook.callCount, 0);
    assert.strictEqual(span.recordException.callCount, 1);
    assert.strictEqual(span.recordException.firstCall.firstArg, timeoutError);
    assert.strictEqual(span.setStatus.callCount, 1);
    assert.deepStrictEqual(span.setStatus.firstCall.firstArg, {
      code: SpanStatusCode.ERROR,
      message: timeoutError.message,
    });
    assert.strictEqual(span.end.callCount, 1);
    assert.deepStrictEqual(originalResolve.args, [[lateResult]]);
    assert.deepStrictEqual(originalReject.args, [
      [timeoutError],
      [connectionError],
    ]);
  });

  it('completes the span once when the command resolves first', () => {
    const { command, span, responseHook, originalResolve, originalReject } =
      traceCommand();
    const firstResult = 'first result';
    const lateResult = 'late result';
    const connectionError = new Error('Connection is closed');
    command.resolve(firstResult);
    command.resolve(lateResult);
    command.reject(connectionError);

    assert.strictEqual(responseHook.callCount, 1);
    assert.strictEqual(responseHook.firstCall.lastArg, firstResult);
    assert.strictEqual(span.recordException.callCount, 0);
    assert.strictEqual(span.setStatus.callCount, 0);
    assert.strictEqual(span.end.callCount, 1);
    assert.deepStrictEqual(originalResolve.args, [[firstResult], [lateResult]]);
    assert.deepStrictEqual(originalReject.args, [[connectionError]]);
  });
});

describe('ioredis', () => {
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
  });
  let ioredis: typeof ioredisTypes.default;
  let instrumentation: IORedisInstrumentation;
  const shouldTest = process.env.RUN_REDIS_TESTS;

  let contextManager: AsyncLocalStorageContextManager;
  beforeEach(() => {
    contextManager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(contextManager);
  });

  afterEach(() => {
    context.disable();
  });

  before(function () {
    // needs to be "function" to have MochaContext "this" context
    if (!shouldTest) {
      // this.skip() workaround
      // https://github.com/mochajs/mocha/issues/2683#issuecomment-375629901
      this.test!.parent!.pending = true;
      this.skip();
    }

    instrumentation = new IORedisInstrumentation();
    instrumentation.setTracerProvider(provider);
    ioredis = require('ioredis');
  });

  it('should have correct module name', () => {
    assert.strictEqual(
      instrumentation.instrumentationName,
      '@opentelemetry/instrumentation-ioredis'
    );
  });

  describe('#createClient()', () => {
    it('should propagate the current span to event handlers', done => {
      const span = provider.getTracer('ioredis-test').startSpan('test span');
      let client: ioredisTypes.Redis;
      const attributes = {
        ...DEFAULT_STABLE_ATTRIBUTES,
        [ATTR_DB_QUERY_TEXT]: 'connect',
      };
      const readyHandler = () => {
        const endedSpans = memoryExporter.getFinishedSpans();
        // Snapshot handshake count for version-independent span assertions.
        const handshakeSpanCount = endedSpans.length;
        try {
          assert.strictEqual(trace.getSpan(context.active()), span);
          // Handshake commands vary across ioredis versions (e.g. v5 sends
          // [connect, info], v6.0 adds hello, v6.1+ adds client for
          // MAINT_NOTIFICATIONS).
          assert.ok(
            handshakeSpanCount >= 2,
            `expected at least 2 handshake spans, got ${handshakeSpanCount}`
          );
          assert.strictEqual(endedSpans[0].name, 'connect');
          assert.ok(
            endedSpans.some(s => s.name === 'info'),
            'expected an info span'
          );
          testUtils.assertPropagation(endedSpans[0], span);

          testUtils.assertSpan(
            endedSpans[0],
            SpanKind.CLIENT,
            attributes,
            [],
            unsetStatus
          );
          span.end();
          const endedSpansAfterEnd = memoryExporter.getFinishedSpans();
          assert.strictEqual(endedSpansAfterEnd.length, handshakeSpanCount + 1);

          assert.strictEqual(
            endedSpansAfterEnd[endedSpansAfterEnd.length - 1].name,
            'test span'
          );
        } catch (err) {
          // Close the client and report the error once to avoid double done().
          client.quit(() => done(err));
          return;
        }
        // Only assert post-quit spans if handshake assertions passed.
        client.quit(() => {
          try {
            const endedSpansAfterQuit = memoryExporter.getFinishedSpans();
            assert.strictEqual(
              endedSpansAfterQuit.length,
              handshakeSpanCount + 2
            );

            assert.strictEqual(
              endedSpansAfterQuit[endedSpansAfterQuit.length - 1].name,
              'quit'
            );
            done();
          } catch (err) {
            done(err);
          }
        });
      };
      const errorHandler = (err: Error) => {
        assert.ifError(err);
        client.quit(done);
      };

      context.with(trace.setSpan(context.active(), span), () => {
        client = new ioredis(REDIS_URL, {
          // client info introduced in ioredis@5.8.0 - by disabling it we can ensure that assertions can remain
          // consistent with ioredis@<5.8.0.
          disableClientInfo: true,
        });
        client.on('ready', readyHandler);
        client.on('error', errorHandler);
      });
    });
  });

  describe('#send_internal_message()', () => {
    // use a random part in key names because redis instance is used for parallel running tests
    const randomId = ((Math.random() * 2 ** 32) >>> 0).toString(16);
    const testKeyName = `test-${randomId}`;
    const hashKeyName = `hash-${randomId}`;

    let client: ioredisTypes.Redis;

    const IOREDIS_CALLBACK_OPERATIONS: Array<{
      description: string;
      name: string;
      args: Array<string>;
      expectedDbStatement: string;
      method: (cb: ioredisTypes.Callback<unknown>) => unknown;
    }> = [
      {
        description: 'insert',
        name: 'hset',
        args: [hashKeyName, 'testField', 'testValue'],
        expectedDbStatement: `${hashKeyName} testField [1 other arguments]`,
        method: (cb: ioredisTypes.Callback<number>) =>
          client.hset(hashKeyName, 'testField', 'testValue', cb),
      },
      {
        description: 'get',
        name: 'get',
        args: [testKeyName],
        expectedDbStatement: `${testKeyName}`,
        method: (cb: ioredisTypes.Callback<string | null>) =>
          client.get(testKeyName, cb),
      },
    ];

    before(done => {
      client = new ioredis(REDIS_URL);
      client.on('error', err => {
        done(err);
      });
      client.on('ready', done);
    });

    beforeEach(async () => {
      await client.set(testKeyName, 'data');
      memoryExporter.reset();
    });

    after(done => {
      client.quit(done);
    });

    afterEach(async () => {
      await client.del(hashKeyName);
      await client.del(testKeyName);
      await client.del('response-hook-test');
      memoryExporter.reset();
    });

    describe('Instrumenting query operations', () => {
      before(() => {
        instrumentation.disable();
        instrumentation = new IORedisInstrumentation();
        instrumentation.setTracerProvider(provider);
        require('ioredis');
      });

      IOREDIS_CALLBACK_OPERATIONS.forEach(command => {
        it(`should create a child span for cb style ${command.description}`, done => {
          const attributes = {
            ...DEFAULT_STABLE_ATTRIBUTES,
            [ATTR_DB_QUERY_TEXT]: `${command.name} ${command.expectedDbStatement}`,
            [ATTR_DB_OPERATION_NAME]: `${command.name}`,
          };
          const span = provider
            .getTracer('ioredis-test')
            .startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            command.method((err, _result) => {
              assert.ifError(err);
              assert.strictEqual(memoryExporter.getFinishedSpans().length, 1);
              span.end();
              const endedSpans = memoryExporter.getFinishedSpans();
              assert.strictEqual(endedSpans.length, 2);
              assert.strictEqual(endedSpans[0].name, command.name);
              testUtils.assertSpan(
                endedSpans[0],
                SpanKind.CLIENT,
                attributes,
                [],
                unsetStatus
              );
              testUtils.assertPropagation(endedSpans[0], span);
              done();
            });
          });
        });
      });

      it('should create a child span for hset promise', async () => {
        const attributes = {
          ...DEFAULT_STABLE_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: `hset ${hashKeyName} random [1 other arguments]`,
          [ATTR_DB_OPERATION_NAME]: 'hset',
        };
        const span = provider.getTracer('ioredis-test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          try {
            await client.hset(hashKeyName, 'random', 'random');
            assert.strictEqual(memoryExporter.getFinishedSpans().length, 1);
            span.end();
            const endedSpans = memoryExporter.getFinishedSpans();
            assert.strictEqual(endedSpans.length, 2);
            assert.strictEqual(endedSpans[0].name, 'hset');
            testUtils.assertSpan(
              endedSpans[0],
              SpanKind.CLIENT,
              attributes,
              [],
              unsetStatus
            );
            testUtils.assertPropagation(endedSpans[0], span);
          } catch (error) {
            assert.ifError(error);
          }
        });
      });

      it('should set span with error when redis return reject', async () => {
        const span = provider.getTracer('ioredis-test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          await client.set('non-int-key', 'non-int-value');
          try {
            // should throw 'ReplyError: ERR value is not an integer or out of range'
            // because the value im the key is not numeric and we try to increment it
            await client.incr('non-int-key');
          } catch (ex: any) {
            const endedSpans = memoryExporter.getFinishedSpans();
            assert.strictEqual(endedSpans.length, 2);
            const ioredisSpan = endedSpans[1];
            // redis 'incr' operation failed with exception, so span should indicate it
            assert.strictEqual(ioredisSpan.status.code, SpanStatusCode.ERROR);
            const exceptionEvent = ioredisSpan.events[0];
            assert.strictEqual(exceptionEvent.name, 'exception');
            assert.strictEqual(
              exceptionEvent.attributes?.[ATTR_EXCEPTION_MESSAGE],
              ex.message
            );
            assert.strictEqual(
              exceptionEvent.attributes?.[ATTR_EXCEPTION_STACKTRACE],
              ex.stack
            );
            assert.strictEqual(
              exceptionEvent.attributes?.[ATTR_EXCEPTION_TYPE],
              ex.name
            );
          }
        });
      });

      it('should create a child span for streamify scanning', done => {
        const attributes = {
          ...DEFAULT_STABLE_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: 'scan 0 MATCH test-* COUNT 1000',
          [ATTR_DB_OPERATION_NAME]: 'scan',
        };
        const span = provider.getTracer('ioredis-test').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const stream = client.scanStream({
            count: 1000,
            match: 'test-*',
          });
          stream
            .on('end', () => {
              assert.strictEqual(memoryExporter.getFinishedSpans().length, 1);
              span.end();
              const endedSpans = memoryExporter.getFinishedSpans();
              assert.strictEqual(endedSpans.length, 2);
              assert.strictEqual(endedSpans[0].name, 'scan');
              testUtils.assertSpan(
                endedSpans[0],
                SpanKind.CLIENT,
                attributes,
                [],
                unsetStatus
              );
              testUtils.assertPropagation(endedSpans[0], span);
              done();
            })
            .on('error', err => {
              done(err);
            });

          // Put stream into flowing mode so it will invoke 'end' listener
          stream.resume();
        });
      });

      it.skip('should create a child span for pubsub', async () => {
        const span = provider.getTracer('ioredis-test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          try {
            // use lazyConnect so we can call the `connect` function and await it.
            // this ensures that all operations are sequential and predictable.
            const pub = new ioredis(REDIS_URL, { lazyConnect: true });
            await pub.connect();
            const sub = new ioredis(REDIS_URL, { lazyConnect: true });
            await sub.connect();
            await sub.subscribe('news', 'music');
            await pub.publish('news', 'Hello world!');
            await pub.publish('music', 'Hello again!');
            await sub.unsubscribe('news', 'music');
            await sub.quit();
            await pub.quit();
            const endedSpans = memoryExporter.getFinishedSpans();
            assert.strictEqual(endedSpans.length, 10);
            span.end();
            assert.strictEqual(endedSpans.length, 11);
            const expectedSpanNames = [
              'connect',
              'info',
              'connect',
              'info',
              'subscribe',
              'publish',
              'publish',
              'unsubscribe',
              'quit',
              'quit',
              'test span',
            ];

            const actualSpanNames = endedSpans.map(s => s.name);
            assert.deepStrictEqual(
              actualSpanNames.sort(),
              expectedSpanNames.sort()
            );

            const attributes = {
              ...DEFAULT_STABLE_ATTRIBUTES,
              [ATTR_DB_QUERY_TEXT]: 'subscribe news music',
            };
            testUtils.assertSpan(
              endedSpans[4],
              SpanKind.CLIENT,
              attributes,
              [],
              unsetStatus
            );
            testUtils.assertPropagation(endedSpans[0], span);
          } catch (error) {
            assert.ifError(error);
          }
        });
      });

      it('should create a child span for multi/transaction', done => {
        const attributes = {
          ...DEFAULT_STABLE_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: 'multi',
          [ATTR_DB_OPERATION_NAME]: 'multi',
        };

        const span = provider.getTracer('ioredis-test').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client
            .multi()
            .set('foo', 'bar')
            .get('foo')
            .exec((err, _results) => {
              assert.ifError(err);

              assert.strictEqual(memoryExporter.getFinishedSpans().length, 4);
              span.end();
              const endedSpans = memoryExporter.getFinishedSpans();
              assert.strictEqual(endedSpans.length, 5);
              assert.strictEqual(endedSpans[0].name, 'multi');
              assert.strictEqual(endedSpans[1].name, 'set');
              assert.strictEqual(endedSpans[2].name, 'get');
              assert.strictEqual(endedSpans[3].name, 'exec');
              assert.ok(
                endedSpans[1].attributes[ATTR_DB_OPERATION_NAME] ===
                  'MULTI set' ||
                  endedSpans[1].attributes[ATTR_DB_OPERATION_NAME] === 'set'
              );

              assert.ok(
                endedSpans[2].attributes[ATTR_DB_OPERATION_NAME] ===
                  'MULTI get' ||
                  endedSpans[2].attributes[ATTR_DB_OPERATION_NAME] === 'get'
              );
              testUtils.assertSpan(
                endedSpans[0],
                SpanKind.CLIENT,
                attributes,
                [],
                unsetStatus
              );
              testUtils.assertPropagation(endedSpans[0], span);
              done();
            });
        });
      });

      it('should create a child span for pipeline', done => {
        const attributes = {
          ...DEFAULT_STABLE_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: 'set foo [1 other arguments]',
          [ATTR_DB_OPERATION_NAME]: 'PIPELINE set',
        };

        const span = provider.getTracer('ioredis-test').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const pipeline = client.pipeline();
          pipeline.set('foo', 'bar');
          pipeline.del('cc');
          pipeline.exec((err, results) => {
            assert.ifError(err);

            assert.strictEqual(memoryExporter.getFinishedSpans().length, 2);
            span.end();
            const endedSpans = memoryExporter.getFinishedSpans();
            assert.strictEqual(endedSpans.length, 3);
            assert.strictEqual(endedSpans[0].name, 'set');
            assert.strictEqual(endedSpans[1].name, 'del');
            assert.strictEqual(endedSpans[2].name, 'test span');
            assert.ok(
              endedSpans[0].attributes[ATTR_DB_OPERATION_NAME] ===
                'PIPELINE set' ||
                endedSpans[0].attributes[ATTR_DB_OPERATION_NAME] === 'set'
            );

            assert.ok(
              endedSpans[1].attributes[ATTR_DB_OPERATION_NAME] ===
                'PIPELINE del' ||
                endedSpans[1].attributes[ATTR_DB_OPERATION_NAME] === 'del'
            );
            attributes[ATTR_DB_OPERATION_NAME] =
              endedSpans[0].attributes[ATTR_DB_OPERATION_NAME] || 'set';

            testUtils.assertSpan(
              endedSpans[0],
              SpanKind.CLIENT,
              attributes,
              [],
              unsetStatus
            );
            testUtils.assertPropagation(endedSpans[0], span);
            done();
          });
        });
      });

      it('should create a child span for get promise', async () => {
        const attributes = {
          ...DEFAULT_STABLE_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: `get ${testKeyName}`,
          [ATTR_DB_OPERATION_NAME]: 'get',
        };
        const span = provider.getTracer('ioredis-test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          try {
            const value = await client.get(testKeyName);
            assert.strictEqual(value, 'data');
            assert.strictEqual(memoryExporter.getFinishedSpans().length, 1);
            span.end();
            const endedSpans = memoryExporter.getFinishedSpans();
            assert.strictEqual(endedSpans.length, 2);
            assert.strictEqual(endedSpans[0].name, 'get');
            testUtils.assertSpan(
              endedSpans[0],
              SpanKind.CLIENT,
              attributes,
              [],
              unsetStatus
            );
            testUtils.assertPropagation(endedSpans[0], span);
          } catch (error) {
            assert.ifError(error);
          }
        });
      });

      it('should create a child span for del', async () => {
        const attributes = {
          ...DEFAULT_STABLE_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: `del ${testKeyName}`,
          [ATTR_DB_OPERATION_NAME]: 'del',
        };
        const span = provider.getTracer('ioredis-test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          try {
            const result = await client.del(testKeyName);
            assert.strictEqual(result, 1);
            assert.strictEqual(memoryExporter.getFinishedSpans().length, 1);
            span.end();
            const endedSpans = memoryExporter.getFinishedSpans();
            assert.strictEqual(endedSpans.length, 2);
            assert.strictEqual(endedSpans[0].name, 'del');
            testUtils.assertSpan(
              endedSpans[0],
              SpanKind.CLIENT,
              attributes,
              [],
              unsetStatus
            );
            testUtils.assertPropagation(endedSpans[0], span);
          } catch (error) {
            assert.ifError(error);
          }
        });
      });

      it('should create a child span for lua', done => {
        const config: IORedisInstrumentationConfig = {
          requireParentSpan: false,
        };
        instrumentation.setConfig(config);

        const attributes = {
          ...DEFAULT_STABLE_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: `evalsha bfbf458525d6a0b19200bfd6db3af481156b367b 1 ${testKeyName}`,
          [ATTR_DB_OPERATION_NAME]: 'evalsha',
        };

        const span = provider.getTracer('ioredis-test').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          // This will define a command echo:
          client.defineCommand('echo', {
            numberOfKeys: 1,
            lua: 'return {KEYS[1],ARGV[1]}',
          });
          // Now `echo` can be used just like any other ordinary command,
          // and ioredis will try to use `EVALSHA` internally when possible for better performance.
          client.echo(testKeyName, (err, result) => {
            assert.ifError(err);

            span.end();
            const endedSpans = memoryExporter.getFinishedSpans();
            const evalshaSpan = endedSpans[0];
            // the script may be already cached on server therefore we get either 2 or 3 spans
            if (endedSpans.length === 3) {
              assert.strictEqual(endedSpans[2].name, 'test span');
              assert.strictEqual(endedSpans[1].name, 'eval');
              assert.strictEqual(endedSpans[0].name, 'evalsha');
              // in this case, server returns NOSCRIPT error for evalsha,
              // telling the client to use EVAL instead
              sanitizeEventForAssertion(evalshaSpan);
              testUtils.assertSpan(
                evalshaSpan,
                SpanKind.CLIENT,
                attributes,
                [
                  {
                    attributes: {
                      [ATTR_EXCEPTION_MESSAGE]:
                        'NOSCRIPT No matching script. Please use EVAL.',
                      [ATTR_EXCEPTION_STACKTRACE]: predictableStackTrace,
                      [ATTR_EXCEPTION_TYPE]: 'ReplyError',
                    },
                    name: 'exception',
                    time: [0, 0],
                    droppedAttributesCount: 0,
                  },
                ],
                {
                  code: SpanStatusCode.ERROR,
                }
              );
            } else {
              assert.strictEqual(endedSpans.length, 2);
              assert.strictEqual(endedSpans[1].name, 'test span');
              assert.strictEqual(endedSpans[0].name, 'evalsha');
              testUtils.assertSpan(
                evalshaSpan,
                SpanKind.CLIENT,
                attributes,
                [],
                unsetStatus
              );
            }
            testUtils.assertPropagation(evalshaSpan, span);
            done();
          });
        });
      });

      describe('sensitive command sanitization', function () {
        after(async () => {
          // cleanup added user (ACL not available in older ioredis versions)
          if (typeof (client as any).acl === 'function') {
            await (client as any).acl('DELUSER', 'testuser');
          }
        });

        it('should redact CONFIG SET arguments in db.statement', async function () {
          const span = provider
            .getTracer('ioredis-test')
            .startSpan('test span');
          await context.with(
            trace.setSpan(context.active(), span),
            async function () {
              await client.config('SET', 'hz', '15');
              span.end();
              const endedSpans = memoryExporter.getFinishedSpans();
              assert.strictEqual(
                endedSpans[0].attributes[ATTR_DB_QUERY_TEXT],
                'config SET [2 other arguments]'
              );
            }
          );
        });

        it('should redact ACL SETUSER arguments in db.statement', async function () {
          if (typeof (client as any).acl !== 'function') {
            this.skip();
          }
          const span = provider
            .getTracer('ioredis-test')
            .startSpan('test span');
          await context.with(
            trace.setSpan(context.active(), span),
            async function () {
              await (client as any).acl('setuser', 'testuser');
              span.end();
              const endedSpans = memoryExporter.getFinishedSpans();
              assert.strictEqual(
                endedSpans[0].attributes[ATTR_DB_QUERY_TEXT],
                'acl setuser [1 other arguments]'
              );
            }
          );
          await (client as any).acl('deluser', 'testuser'); // cleanup
        });

        it('should redact GETSET value in db.statement', async function () {
          const span = provider
            .getTracer('ioredis-test')
            .startSpan('test span');
          await context.with(
            trace.setSpan(context.active(), span),
            async function () {
              await client.getset(testKeyName, 'secret-value');
              span.end();
              const endedSpans = memoryExporter.getFinishedSpans();
              assert.strictEqual(
                endedSpans[0].attributes[ATTR_DB_QUERY_TEXT],
                `getset ${testKeyName} [1 other arguments]`
              );
            }
          );
        });

        it('should redact PSETEX value in db.statement', async function () {
          const span = provider
            .getTracer('ioredis-test')
            .startSpan('test span');
          await context.with(
            trace.setSpan(context.active(), span),
            async function () {
              await client.psetex(testKeyName, 60000, 'secret-value');
              span.end();
              const endedSpans = memoryExporter.getFinishedSpans();
              assert.strictEqual(
                endedSpans[0].attributes[ATTR_DB_QUERY_TEXT],
                `psetex ${testKeyName} [2 other arguments]`
              );
            }
          );
        });
      });
    });

    describe('Instrumenting without parent span', () => {
      before(() => {
        const config: IORedisInstrumentationConfig = {
          requireParentSpan: true,
        };
        instrumentation.setConfig(config);
      });
      it('should not create child span for query', async () => {
        await client.set(testKeyName, 'data');
        const result = await client.del(testKeyName);
        assert.strictEqual(result, 1);
        assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);
      });

      it('should not create child span for connect', async () => {
        const lazyClient = new ioredis(REDIS_URL, { lazyConnect: true });
        await lazyClient.connect();
        const spans = memoryExporter.getFinishedSpans();
        await lazyClient.quit();
        assert.strictEqual(spans.length, 0);
      });
    });

    describe('Instrumentation with requireParentSpan', () => {
      it('should instrument queries with requireParentSpan equal false', async () => {
        const config: IORedisInstrumentationConfig = {
          requireParentSpan: false,
        };
        instrumentation.setConfig(config);

        await client.set(testKeyName, 'data');
        const result = await client.del(testKeyName);
        assert.strictEqual(result, 1);
        const endedSpans = memoryExporter.getFinishedSpans();

        assert.strictEqual(endedSpans.length, 2);
        testUtils.assertSpan(
          endedSpans[0],
          SpanKind.CLIENT,
          {
            ...DEFAULT_STABLE_ATTRIBUTES,
            [ATTR_DB_QUERY_TEXT]: `set ${testKeyName} [1 other arguments]`,
            [ATTR_DB_OPERATION_NAME]: 'set',
          },
          [],
          unsetStatus
        );
      });

      it.skip('should instrument connect with requireParentSpan equal false', async () => {
        const config: IORedisInstrumentationConfig = {
          requireParentSpan: false,
        };
        instrumentation.setConfig(config);

        const lazyClient = new ioredis(REDIS_URL, { lazyConnect: true });
        await lazyClient.connect();
        const endedSpans = memoryExporter.getFinishedSpans();
        assert.strictEqual(endedSpans.length, 2);
        assert.strictEqual(endedSpans[0].name, 'connect');
        assert.strictEqual(endedSpans[1].name, 'info');

        await lazyClient.quit();
        testUtils.assertSpan(
          endedSpans[0],
          SpanKind.CLIENT,
          {
            ...DEFAULT_STABLE_ATTRIBUTES,
            [ATTR_DB_QUERY_TEXT]: 'connect',
          },
          [],
          unsetStatus
        );
      });

      it('should not instrument queries with requireParentSpan equal true', async () => {
        const config: IORedisInstrumentationConfig = {
          requireParentSpan: true,
        };
        instrumentation.setConfig(config);

        await client.set(testKeyName, 'data');
        const result = await client.del(testKeyName);
        assert.strictEqual(result, 1);

        assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);
      });

      it('should not instrument connect with requireParentSpan equal true', async () => {
        const config: IORedisInstrumentationConfig = {
          requireParentSpan: true,
        };
        instrumentation.setConfig(config);

        const lazyClient = new ioredis(REDIS_URL, { lazyConnect: true });
        await lazyClient.connect();
        const endedSpans = memoryExporter.getFinishedSpans();
        assert.strictEqual(endedSpans.length, 0);

        await lazyClient.quit();
      });
    });

    describe('Instrumenting with a custom db.statement serializer', () => {
      const dbStatementSerializer: DbStatementSerializer = (cmdName, cmdArgs) =>
        `FOOBAR_${cmdName}: ${cmdArgs[0]}`;
      before(() => {
        const config: IORedisInstrumentationConfig = {
          dbStatementSerializer,
        };
        instrumentation.setConfig(config);
      });

      for (const useCallback of [false, true]) {
        it(`should preserve query results when the serializer throws (${useCallback ? 'callback' : 'promise'})`, async () => {
          const serializer = sinon
            .stub()
            .throws(new Error('serializer failed'));
          instrumentation.setConfig({
            dbStatementSerializer: serializer,
            requireParentSpan: false,
          });

          try {
            const result = useCallback
              ? await new Promise((resolve, reject) => {
                  client.get(testKeyName, (err, value) => {
                    if (err) reject(err);
                    else resolve(value);
                  });
                })
              : await client.get(testKeyName);

            assert.strictEqual(result, 'data');
            sinon.assert.calledOnceWithExactly(serializer, 'get', [
              testKeyName,
            ]);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assert.strictEqual(spans[0].name, 'get');
            assert.strictEqual(
              spans[0].attributes[ATTR_DB_QUERY_TEXT],
              undefined
            );
            assert.strictEqual(spans[0].status.code, SpanStatusCode.UNSET);
          } finally {
            instrumentation.setConfig({ dbStatementSerializer });
          }
        });
      }

      it('should preserve Redis errors when the serializer throws', async () => {
        instrumentation.setConfig({
          dbStatementSerializer: () => {
            throw new Error('serializer failed');
          },
          requireParentSpan: false,
        });

        try {
          await assert.rejects(client.lpop(testKeyName), /WRONGTYPE/);
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, 1);
          assert.strictEqual(
            spans[0].attributes[ATTR_DB_QUERY_TEXT],
            undefined
          );
          assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
          assert.match(spans[0].status.message!, /WRONGTYPE/);
        } finally {
          instrumentation.setConfig({ dbStatementSerializer });
        }
      });

      IOREDIS_CALLBACK_OPERATIONS.forEach(command => {
        it(`should tag the span with a custom db.statement for cb style ${command.description}`, done => {
          const dbQueryText = dbStatementSerializer(command.name, command.args);
          const attributes = {
            ...DEFAULT_STABLE_ATTRIBUTES,
            [ATTR_DB_QUERY_TEXT]: dbQueryText,
            [ATTR_DB_OPERATION_NAME]: `${command.name}`,
          };
          const span = provider
            .getTracer('ioredis-test')
            .startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            command.method((err, _result) => {
              assert.ifError(err);
              assert.strictEqual(memoryExporter.getFinishedSpans().length, 1);
              span.end();
              const endedSpans = memoryExporter.getFinishedSpans();
              assert.strictEqual(endedSpans.length, 2);
              assert.strictEqual(endedSpans[0].name, command.name);
              testUtils.assertSpan(
                endedSpans[0],
                SpanKind.CLIENT,
                attributes,
                [],
                unsetStatus
              );
              testUtils.assertPropagation(endedSpans[0], span);
              done();
            });
          });
        });
      });
    });

    describe('Removing instrumentation', () => {
      before(() => {
        instrumentation.disable();
      });

      IOREDIS_CALLBACK_OPERATIONS.forEach(operation => {
        it(`should not create a child span for cb style ${operation.description}`, done => {
          const span = provider
            .getTracer('ioredis-test')
            .startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            operation.method((err, _) => {
              assert.ifError(err);
              assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);
              span.end();
              const endedSpans = memoryExporter.getFinishedSpans();
              assert.strictEqual(endedSpans.length, 1);
              assert.strictEqual(endedSpans[0], span);
              done();
            });
          });
        });
      });

      it('should not create a child span for hset promise upon error', async () => {
        const span = provider.getTracer('ioredis-test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          try {
            await client.hset(hashKeyName, 'random', 'random');
            assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);
            span.end();
            const endedSpans = memoryExporter.getFinishedSpans();
            assert.strictEqual(endedSpans.length, 1);
            assert.strictEqual(endedSpans[0].name, 'test span');
          } catch (error) {
            assert.ifError(error);
          }
        });
      });
    });

    describe('Instrumenting with a custom hooks', () => {
      before(() => {
        instrumentation.disable();
        instrumentation = new IORedisInstrumentation();
        instrumentation.setTracerProvider(provider);
        require('ioredis');
      });

      it('should call requestHook when set in config', async () => {
        const requestHook = sinon.spy(
          (span: Span, requestInfo: IORedisRequestHookInformation) => {
            span.setAttribute(
              'attribute key from request hook',
              'custom value from request hook'
            );
          }
        );
        instrumentation.setConfig(<IORedisInstrumentationConfig>{
          requestHook,
        });

        const span = provider.getTracer('ioredis-test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          await client.incr('request-hook-test');
          const endedSpans = memoryExporter.getFinishedSpans();
          assert.strictEqual(endedSpans.length, 1);
          assert.strictEqual(
            endedSpans[0].attributes['attribute key from request hook'],
            'custom value from request hook'
          );
        });

        sinon.assert.calledOnce(requestHook);
        const [, requestInfo] = requestHook.firstCall.args;
        assert.ok(
          /\d{1,4}\.\d{1,4}\.\d{1,5}.*/.test(
            requestInfo.moduleVersion as string
          )
        );
        assert.strictEqual(requestInfo.cmdName, 'incr');
        assert.deepStrictEqual(requestInfo.cmdArgs, ['request-hook-test']);
      });

      it('should ignore requestHook which throws exception', async () => {
        const requestHook = sinon.spy(
          (span: Span, _requestInfo: IORedisRequestHookInformation) => {
            span.setAttribute(
              'attribute key BEFORE exception',
              'this attribute is added to span BEFORE exception is thrown thus we can expect it'
            );
            throw Error('error thrown in requestHook');
          }
        );
        instrumentation.setConfig(<IORedisInstrumentationConfig>{
          requestHook,
        });

        const span = provider.getTracer('ioredis-test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          await client.incr('request-hook-throw-test');
          const endedSpans = memoryExporter.getFinishedSpans();
          assert.strictEqual(endedSpans.length, 1);
          assert.strictEqual(
            endedSpans[0].attributes['attribute key BEFORE exception'],
            'this attribute is added to span BEFORE exception is thrown thus we can expect it'
          );
        });

        sinon.assert.threw(requestHook);
      });

      it('should call responseHook when set in config', async () => {
        const responseHook = sinon.spy(
          (
            span: Span,
            cmdName: string,
            _cmdArgs: Array<string | Buffer | number>,
            response: unknown
          ) => {
            span.setAttribute(
              'attribute key from hook',
              'custom value from hook'
            );
          }
        );
        instrumentation.setConfig(<IORedisInstrumentationConfig>{
          responseHook,
        });

        const span = provider.getTracer('ioredis-test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          await client.set('response-hook-test', 'test-value');
          const endedSpans = memoryExporter.getFinishedSpans();
          assert.strictEqual(endedSpans.length, 1);
          assert.strictEqual(
            endedSpans[0].attributes['attribute key from hook'],
            'custom value from hook'
          );
        });

        sinon.assert.calledOnce(responseHook);
        const [, cmdName, , response] = responseHook.firstCall.args as [
          Span,
          string,
          unknown,
          Buffer,
        ];
        assert.strictEqual(cmdName, 'set');
        assert.strictEqual(response.toString(), 'OK');
      });

      it('should ignore responseHook which throws exception', async () => {
        const responseHook = sinon.spy(
          (
            _span: Span,
            _cmdName: string,
            _cmdArgs: Array<string | Buffer | number>,
            _response: unknown
          ) => {
            throw Error('error thrown in responseHook');
          }
        );
        instrumentation.setConfig(<IORedisInstrumentationConfig>{
          responseHook,
        });

        const span = provider.getTracer('ioredis-test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          await client.incr('response-hook-throw-test');
          const endedSpans = memoryExporter.getFinishedSpans();

          // hook throw exception, but span should not be affected
          assert.strictEqual(endedSpans.length, 1);
        });

        sinon.assert.threw(responseHook);
      });
    });

    describe('setConfig - custom dbStatementSerializer config', () => {
      const dbStatementSerializer = (
        cmdName: string,
        cmdArgs: Array<string | Buffer | number | any>
      ) => {
        return Array.isArray(cmdArgs) && cmdArgs.length
          ? `FooBar_${cmdName} ${cmdArgs.join(',')}`
          : cmdName;
      };
      const config: IORedisInstrumentationConfig = {
        dbStatementSerializer: dbStatementSerializer,
      };
      before(() => {
        instrumentation.setConfig(config);
      });
      after(() => {
        instrumentation.setConfig();
      });

      IOREDIS_CALLBACK_OPERATIONS.forEach(operation => {
        it(`should properly execute the db statement serializer for operation ${operation.description}`, done => {
          const span = provider
            .getTracer('ioredis-test')
            .startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            operation.method((err, _) => {
              assert.ifError(err);
              span.end();
              const endedSpans = memoryExporter.getFinishedSpans();
              assert.strictEqual(endedSpans.length, 2);
              const expectedStatement = dbStatementSerializer(
                operation.name,
                operation.args
              );
              assert.strictEqual(
                endedSpans[0].attributes[ATTR_DB_QUERY_TEXT],
                expectedStatement
              );
              done();
            });
          });
        });
      });
    });
  });

  it('should work with ESM usage', async () => {
    await testUtils.runTestFixture({
      cwd: __dirname,
      argv: ['fixtures/use-ioredis.mjs', REDIS_URL],
      env: {
        NODE_OPTIONS:
          '--experimental-loader=@opentelemetry/instrumentation/hook.mjs',
        NODE_NO_WARNINGS: '1',
      },
      checkResult: (err, stdout, stderr) => {
        assert.ifError(err);
      },
      checkCollector: (collector: testUtils.TestCollector) => {
        const spans = collector.sortedSpans;
        assert.strictEqual(spans[0].name, 'manual');
        assert.strictEqual(spans[1].name, 'set');
        assert.strictEqual(spans[1].parentSpanId, spans[0].spanId);
        assert.strictEqual(spans[2].name, 'get');
        assert.strictEqual(spans[2].parentSpanId, spans[0].spanId);
      },
    });
  });
});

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
  ROOT_CONTEXT,
} from '@opentelemetry/api';
import * as testUtils from '@opentelemetry/contrib-test-utils';
import * as assert from 'assert';
import { RedisInstrumentation } from '../../src';
import {
  ATTR_DB_SYSTEM_NAME,
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
} from '@opentelemetry/semantic-conventions';

const instrumentation = testUtils.registerInstrumentationTesting(
  new RedisInstrumentation()
);

import type { Callback } from '../../src/v2-v3/internal-types';
import { RedisResponseCustomAttributeFunction } from '../../src/types';

const CONFIG = {
  host: process.env.OPENTELEMETRY_REDIS_HOST || 'localhost',
  port: Number(process.env.OPENTELEMETRY_REDIS_PORT || 63790),
};

const URL = `redis://${CONFIG.host}:${CONFIG.port}`;

const DEFAULT_ATTRIBUTES = {
  [ATTR_DB_SYSTEM_NAME]: 'redis',
  [ATTR_SERVER_ADDRESS]: CONFIG.host,
  [ATTR_SERVER_PORT]: CONFIG.port,
};

const unsetStatus: SpanStatus = {
  code: SpanStatusCode.UNSET,
};

describe('redis v2-v3', () => {
  let redis: any;
  const shouldTest = process.env.RUN_REDIS_TESTS;
  const tracer = trace.getTracer('external');

  before(function () {
    // needs to be "function" to have MochaContext "this" context
    if (!shouldTest) {
      // this.skip() workaround
      // https://github.com/mochajs/mocha/issues/2683#issuecomment-375629901
      this.test!.parent!.pending = true;
      this.skip();
    }

    redis = require('redis');
  });

  describe('#createClient()', () => {
    it('should propagate the current span to event handlers', done => {
      const span = tracer.startSpan('test span');
      let client: any;
      const readyHandler = () => {
        assert.strictEqual(trace.getSpan(context.active()), span);
        client.quit(done);
      };
      const errorHandler = (err: Error) => {
        assert.ifError(err);
        client.quit(done);
      };

      context.with(trace.setSpan(context.active(), span), () => {
        client = redis.createClient(URL);
        client.on('ready', readyHandler);
        client.on('error', errorHandler);
      });
    });
  });

  describe('#send_internal_message()', () => {
    let client: any;

    const REDIS_OPERATIONS: Array<{
      description: string;
      command: string;
      args: string[];
      expectedDbStatementStable: string;
      method: (cb: Callback<unknown>) => unknown;
    }> = [
      {
        description: 'insert',
        command: 'hset',
        args: ['hash', 'random', 'random'],
        expectedDbStatementStable: 'hset hash random [1 other arguments]',
        method: (cb: Callback<number>) =>
          client.hset('hash', 'random', 'random', cb),
      },
      {
        description: 'get',
        command: 'get',
        args: ['test'],
        expectedDbStatementStable: 'get test',
        method: (cb: Callback<string | null>) => client.get('test', cb),
      },
      {
        description: 'delete',
        command: 'del',
        args: ['test'],
        expectedDbStatementStable: 'del test',
        method: (cb: Callback<number>) => client.del('test', cb),
      },
    ];

    before(done => {
      client = redis.createClient(URL);
      client.on('error', (err: any) => {
        done(err);
      });
      client.on('ready', done);
    });

    beforeEach(done => {
      client.set('test', 'data', () => {
        testUtils.resetMemoryExporter();
        done();
      });
    });

    after(done => {
      client.quit(done);
    });

    afterEach(done => {
      client.del('hash', () => {
        testUtils.resetMemoryExporter();
        done();
      });
    });
    describe('semconv stability config', () => {
      function recordSpanForOperation(operation: any, cb: (span: any) => void) {
        operation.method((err: unknown) => {
          assert.ifError(err);
          const [span] = testUtils.getTestSpans();
          cb(span);
        });
      }

      describe('semconv stability with get operation', () => {
        const operation = REDIS_OPERATIONS.find(op => op.command === 'get')!;

        it('should always emit stable attributes', done => {
          recordSpanForOperation(operation, span => {
            assert.strictEqual(span.attributes[ATTR_DB_SYSTEM_NAME], 'redis');
            assert.strictEqual(
              span.attributes[ATTR_DB_QUERY_TEXT],
              operation.expectedDbStatementStable
            );
            assert.strictEqual(
              span.attributes[ATTR_SERVER_ADDRESS],
              CONFIG.host
            );
            assert.strictEqual(span.attributes[ATTR_SERVER_PORT], CONFIG.port);

            assert.ok(!('db.system' in span.attributes));
            assert.ok(!('db.statement' in span.attributes));
            assert.ok(!('net.peer.name' in span.attributes));
            done();
          });
        });
      });
    });

    describe('Instrumenting query operations', () => {
      REDIS_OPERATIONS.forEach(operation => {
        it(`should create a child span for ${operation.description}`, done => {
          const attributes = {
            ...DEFAULT_ATTRIBUTES,
            [ATTR_DB_OPERATION_NAME]: operation.command,
            [ATTR_DB_QUERY_TEXT]: operation.expectedDbStatementStable,
          };
          const span = tracer.startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            operation.method((err, _result) => {
              assert.ifError(err);
              assert.strictEqual(testUtils.getTestSpans().length, 1);
              span.end();
              const endedSpans = testUtils.getTestSpans();
              assert.strictEqual(endedSpans.length, 2);
              assert.strictEqual(
                endedSpans[0].name,
                `redis-${operation.command}`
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
      });

      it('should invoke callback with original command context', () => {
        const rootSpan = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), rootSpan), () => {
          client.set('callbacksTestKey', 'value', () => {
            const activeSpan = trace.getSpan(context.active());
            assert.strictEqual(activeSpan, rootSpan);
          });
        });
      });
    });

    describe('sensitive command sanitization', () => {
      it('should redact CONFIG SET arguments in db.statement', function (done) {
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.config('set', 'hz', '15', (err: unknown) => {
            try {
              assert.ifError(err);
              span.end();
              const endedSpans = testUtils.getTestSpans();
              assert.strictEqual(
                endedSpans[0].attributes[ATTR_DB_QUERY_TEXT],
                'config set [2 other arguments]'
              );
              done();
            } catch (error) {
              done(error);
            }
          });
        });
      });

      it('should redact GETSET value in db.statement', function (done) {
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.getset('test', 'secret-value', (err: unknown) => {
            try {
              assert.ifError(err);
              span.end();
              const endedSpans = testUtils.getTestSpans();
              assert.strictEqual(
                endedSpans[0].attributes[ATTR_DB_QUERY_TEXT],
                'getset test [1 other arguments]'
              );
              done();
            } catch (err) {
              done(err);
            }
          });
        });
      });

      it('should redact PSETEX value in db.statement', function (done) {
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.psetex('test', 60000, 'secret-value', (err: unknown) => {
            try {
              assert.ifError(err);
              span.end();
              const endedSpans = testUtils.getTestSpans();
              assert.strictEqual(
                endedSpans[0].attributes[ATTR_DB_QUERY_TEXT],
                'psetex test [2 other arguments]'
              );
              done();
            } catch (err) {
              done(err);
            }
          });
        });
      });
    });

    describe('when dbStatementSerializer throws', () => {
      beforeEach(() => {
        instrumentation.setConfig({
          dbStatementSerializer() {
            throw new Error('serializer failed');
          },
        });
      });

      afterEach(() => {
        instrumentation.setConfig({});
      });

      it('returns the reply without recording query text', done => {
        client.get('test', (err: Error | null, reply: string | null) => {
          assert.ifError(err);
          assert.strictEqual(reply, 'data');
          const spans = testUtils.getTestSpans();
          assert.strictEqual(spans.length, 1);
          const [span] = spans;
          assert.strictEqual(span.status.code, SpanStatusCode.UNSET);
          assert.ok(!(ATTR_DB_QUERY_TEXT in span.attributes));
          done();
        });
      });

      it('reports the Redis error to the callback and span', done => {
        client.lpop('test', (err: NodeJS.ErrnoException | null) => {
          assert.ok(err);
          assert.strictEqual(err.code, 'WRONGTYPE');
          const spans = testUtils.getTestSpans();
          assert.strictEqual(spans.length, 1);
          const [span] = spans;
          assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
          assert.strictEqual(span.status.message, err.message);
          assert.ok(!(ATTR_DB_QUERY_TEXT in span.attributes));
          done();
        });
      });
    });

    describe('dbStatementSerializer config', () => {
      const dbStatementSerializer = (
        cmdName: string,
        cmdArgs: Array<string | Buffer>
      ) => {
        return Array.isArray(cmdArgs) && cmdArgs.length
          ? `${cmdName} ${cmdArgs.join(' ')}`
          : cmdName;
      };

      beforeEach(() => {
        instrumentation.setConfig({ dbStatementSerializer });
      });

      REDIS_OPERATIONS.forEach(operation => {
        it(`should properly execute the db statement serializer for operation ${operation.description}`, done => {
          const span = tracer.startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            operation.method((err, _) => {
              assert.ifError(err);
              span.end();
              const endedSpans = testUtils.getTestSpans();
              assert.strictEqual(endedSpans.length, 2);
              const expectedStatement = dbStatementSerializer(
                operation.command,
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

    describe('responseHook config', () => {
      describe('valid responseHook', () => {
        const dataFieldName = 'redis.data';

        const responseHook: RedisResponseCustomAttributeFunction = (
          span: Span,
          _cmdName: string,
          _cmdArgs: Array<string | Buffer>,
          response: unknown
        ) => {
          span.setAttribute(dataFieldName, new String(response).toString());
        };

        beforeEach(() => {
          instrumentation.setConfig({ responseHook });
        });

        REDIS_OPERATIONS.forEach(operation => {
          it(`should apply responseHook for operation ${operation.description}`, done => {
            operation.method((err, reply) => {
              assert.ifError(err);
              const endedSpans = testUtils.getTestSpans();
              assert.strictEqual(
                endedSpans[0].attributes[dataFieldName],
                new String(reply).toString()
              );
              done();
            });
          });
        });
      });

      describe('invalid responseHook', () => {
        const badResponseHook: RedisResponseCustomAttributeFunction = (
          _span: Span,
          _cmdName: string,
          _cmdArgs: Array<string | Buffer>,
          _response: unknown
        ) => {
          throw 'Some kind of error';
        };

        beforeEach(() => {
          instrumentation.setConfig({ responseHook: badResponseHook });
        });

        REDIS_OPERATIONS.forEach(operation => {
          it(`should not fail because of responseHook error for operation ${operation.description}`, done => {
            operation.method((err, _reply) => {
              assert.ifError(err);
              const endedSpans = testUtils.getTestSpans();
              assert.strictEqual(endedSpans.length, 1);
              done();
            });
          });
        });
      });
    });

    describe('requireParentSpan config', () => {
      beforeEach(() => {
        instrumentation.setConfig({ requireParentSpan: true });
      });

      REDIS_OPERATIONS.forEach(operation => {
        it(`should not create span without parent span for operation ${operation.description}`, done => {
          context.with(ROOT_CONTEXT, () => {
            operation.method((err, _) => {
              assert.ifError(err);
              const endedSpans = testUtils.getTestSpans();
              assert.strictEqual(endedSpans.length, 0);
              done();
            });
          });
        });

        it(`should create span when a parent span exists for operation ${operation.description}`, done => {
          const span = tracer.startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            operation.method((err, _) => {
              assert.ifError(err);
              const endedSpans = testUtils.getTestSpans();
              assert.strictEqual(endedSpans.length, 1);
              done();
            });
          });
        });
      });
    });
  });
});

/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  SpanAttributes,
  SpanStatusCode,
  context,
  Span,
  SpanKind,
  SpanStatus,
  trace,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import * as testUtils from '@opentelemetry/contrib-test-utils';
import {
  TracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace';
import { DataPoint, Histogram } from '@opentelemetry/sdk-metrics';
import * as assert from 'assert';
import type * as pg from 'pg';
import * as sinon from 'sinon';
import stringify from 'safe-stable-stringify';
import {
  PgInstrumentation,
  PgInstrumentationConfig,
  PgResponseHookInformation,
} from '../src';
import { AttributeNames } from '../src/enums/AttributeNames';
import { TimedEvent } from './types';
import {
  ATTR_DB_OPERATION_NAME,
  ATTR_ERROR_TYPE,
  METRIC_DB_CLIENT_OPERATION_DURATION,
  ATTR_DB_SYSTEM_NAME,
  DB_SYSTEM_NAME_VALUE_POSTGRESQL,
  ATTR_DB_NAMESPACE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_DB_QUERY_TEXT,
} from '@opentelemetry/semantic-conventions';
import { addSqlCommenterComment } from '@opentelemetry/sql-common';

const memoryExporter = new InMemorySpanExporter();

const CONFIG = {
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
  database: process.env.POSTGRES_DB || 'otel_pg_database',
  host: process.env.POSTGRES_HOST || 'localhost',
  port: process.env.POSTGRES_PORT
    ? parseInt(process.env.POSTGRES_PORT, 10)
    : 15432,
};

const DEFAULT_ATTRIBUTES = {
  [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_POSTGRESQL,
  [ATTR_DB_NAMESPACE]: CONFIG.database,
  [ATTR_SERVER_ADDRESS]: CONFIG.host,
  [ATTR_SERVER_PORT]: CONFIG.port,
};

const unsetStatus: SpanStatus = {
  code: SpanStatusCode.UNSET,
};

const runCallbackTest = (
  span: Span | null,
  attributes: SpanAttributes,
  events: TimedEvent[],
  status: SpanStatus = unsetStatus,
  spansLength = 1,
  spansIndex = 0
) => {
  const spans = memoryExporter.getFinishedSpans();
  assert.strictEqual(spans.length, spansLength);
  const pgSpan = spans[spansIndex];
  testUtils.assertSpan(pgSpan, SpanKind.CLIENT, attributes, events, status);
  if (span) {
    testUtils.assertPropagation(pgSpan, span);
  }
};

describe('pg', () => {
  function create(config: PgInstrumentationConfig = {}) {
    instrumentation.setConfig(config);
    instrumentation.enable();

    // Disable and enable the instrumentation to visit unwrap calls
    instrumentation.disable();
    instrumentation.enable();
  }

  let postgres: typeof pg;
  let client: pg.Client;
  let instrumentation: PgInstrumentation;
  let contextManager: AsyncLocalStorageContextManager;
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
  });
  const tracer = provider.getTracer('external');

  const testPostgres = process.env.RUN_POSTGRES_TESTS;
  const shouldTest = testPostgres; // Skips these tests if false (default)

  function getExecutedQueries() {
    return (client as any).queryQueue.push.args.flat() as (pg.Query & {
      text?: string;
    })[];
  }

  before(async function () {
    const skip = () => {
      // this.skip() workaround
      // https://github.com/mochajs/mocha/issues/2683#issuecomment-375629901
      this.test!.parent!.pending = true;
      this.skip();
    };

    if (!shouldTest) {
      skip();
    }

    instrumentation = new PgInstrumentation();

    contextManager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(contextManager);
    instrumentation.setTracerProvider(provider);

    postgres = require('pg');
    client = new postgres.Client(CONFIG);

    await client.connect();
  });

  after(async () => {
    await client.end();
  });

  beforeEach(() => {
    memoryExporter.reset();

    contextManager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(contextManager);

    // Add a spy on the underlying client's internal query queue so that
    // we could assert on what the final queries are that are executed
    sinon.spy((client as any).queryQueue, 'push');
  });

  afterEach(() => {
    memoryExporter.reset();
    context.disable();
    sinon.restore();
  });

  it('should return an instrumentation', () => {
    assert.ok(instrumentation instanceof PgInstrumentation);
  });

  it('should have correct name', () => {
    assert.strictEqual(
      instrumentation.instrumentationName,
      '@opentelemetry/instrumentation-pg'
    );
  });

  it('should maintain pg module error throwing behavior with bad arguments', () => {
    const assertPgError = (e: Error) => {
      const src = e.stack!.split('\n').map(line => line.trim())[1];
      return /node_modules[/\\]pg/.test(src);
    };

    const errorThrowCases = [
      { fn: () => (client as any).query(), desc: 'no args provided' },
      { fn: () => (client as any).query(null), desc: 'null as only arg' },
      {
        fn: () => (client as any).query(undefined),
        desc: 'undefined as only arg',
      },
    ];

    errorThrowCases.forEach(({ fn, desc }) => {
      assert.throws(fn, assertPgError, `pg should throw when ${desc}`);
      const spans = memoryExporter.getFinishedSpans();
      assert.ok(spans.length > 0, 'No spans recorded');

      const exceptionEvents = spans[0].events.filter(
        e => e.name === 'exception'
      );

      assert.strictEqual(
        exceptionEvents.length,
        1,
        'Expected one exception event'
      );

      const event = exceptionEvents[0];
      assert.strictEqual(
        event.attributes!['exception.message'],
        "PostgreSQL error of type 'TypeError' occurred (code: UNKNOWN)"
      );
      assert.ok(event.time.length === 2, 'Event time should be a HrTime array');

      memoryExporter.reset();
    });

    assert.doesNotThrow(
      () =>
        (client as any).query({ foo: 'bar' }, undefined, () => {
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, 1);
          const exceptionEvents = spans[0].events.filter(
            e => e.name === 'exception'
          );
          assert.strictEqual(
            exceptionEvents.length,
            1,
            'Expected 1 exception event'
          );
          memoryExporter.reset();
        }),
      'pg should not throw when invalid config args are provided'
    );
  });

  describe('#client.connect(...)', () => {
    let connClient: pg.Client;

    beforeEach(() => {
      connClient = new postgres.Client(CONFIG);
    });

    afterEach(async () => {
      await connClient.end();
    });

    it('should not return a promise when callback is provided', done => {
      const res = connClient.connect(err => {
        assert.strictEqual(err, null);
        done();
      });
      assert.strictEqual(res, undefined, 'No promise is returned');
    });

    it('should pass the client connection object in the callback function', done => {
      connClient.connect(function (err: Error) {
        // Even though the documented signature for connect() callback is `(err) => void`
        // `pg` actually also passes the client if the connection was successful and some
        // packages(`knex`) might rely on that
        // https://github.com/brianc/node-postgres/blob/master/packages/pg/lib/client.js#L282
        assert.strictEqual(arguments[1], connClient);
        done();
      });
    });

    it('should return a promise if callback is not provided', done => {
      connClient
        .connect()
        .then(() => {
          // Note: pg's documented Promise return type is `Promise<void>`, but
          // some pg versions resolve with the client itself. We only assert
          // the connect span was created.
          assert.deepStrictEqual(
            memoryExporter.getFinishedSpans()[0].name,
            'pg.connect'
          );
          done();
        })
        .catch(done);
    });

    it('should throw on failure', done => {
      connClient = new postgres.Client({ ...CONFIG, port: 59999 });
      connClient
        .connect()
        .then(() => assert.fail('expected connect to throw'))
        .catch(err => {
          assert(err instanceof Error);
          done();
        });
    });

    it('should call back with an error', done => {
      connClient = new postgres.Client({ ...CONFIG, port: 59999 });
      connClient.connect(err => {
        assert(err instanceof Error);
        done();
      });
    });

    it('should intercept connect', async () => {
      const span = tracer.startSpan('test span');
      context.with(trace.setSpan(context.active(), span), async () => {
        await connClient.connect();
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1);
        const connectSpan = spans[0];
        assert.deepStrictEqual(connectSpan.name, 'pg.connect');
        testUtils.assertSpan(
          connectSpan,
          SpanKind.CLIENT,
          DEFAULT_ATTRIBUTES,
          [],
          { code: SpanStatusCode.UNSET }
        );

        testUtils.assertPropagation(connectSpan, span);
      });
    });

    it('should not generate traces when requireParentSpan=true is specified', async () => {
      instrumentation.setConfig({
        requireParentSpan: true,
      });
      memoryExporter.reset();
      await connClient.connect();
      const spans = memoryExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 0);
    });

    describe('when specifying a connectionHook configuration', () => {
      const dataAttributeName = 'pg_connection_data';

      // The hook adds a stringified version of the args it receives to the
      // span, which asserts both that it was called and what it was given.
      const attributesAfterHook = {
        ...DEFAULT_ATTRIBUTES,
        [dataAttributeName]: stringify({
          connection: {
            database: CONFIG.database,
            port: CONFIG.port,
            host: CONFIG.host,
            user: CONFIG.user,
          },
        }),
      };

      afterEach(() => {
        // Reset config for subsequent tests
        create({});
      });

      describe('AND valid connectionHook', () => {
        beforeEach(() => {
          create({
            connectionHook: (span, connectionInfo) => {
              span.setAttribute(dataAttributeName, stringify(connectionInfo));
            },
          });
          memoryExporter.reset();
        });

        it('should attach connection hook data to the span for connect returning a Promise', async () => {
          await connClient.connect();
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, 1);
          assert.strictEqual(spans[0].name, 'pg.connect');
          testUtils.assertSpan(
            spans[0],
            SpanKind.CLIENT,
            attributesAfterHook,
            [],
            unsetStatus
          );
        });

        it('should attach connection hook data to the span for connect with callback', done => {
          const res = connClient.connect(err => {
            assert.strictEqual(err, null);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            testUtils.assertSpan(
              spans[0],
              SpanKind.CLIENT,
              attributesAfterHook,
              [],
              unsetStatus
            );
            done();
          });
          assert.strictEqual(res, undefined, 'No promise is returned');
        });

        it('should attach connection hook data to the span when connect fails', done => {
          connClient = new postgres.Client({ ...CONFIG, port: 59999 });
          connClient.connect(err => {
            // The connection is already closed here, so `end()` on this
            // client would never resolve in afterEach.
            connClient = new postgres.Client(CONFIG);
            try {
              assert(err instanceof Error);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
              assert.strictEqual(
                spans[0].attributes[dataAttributeName],
                stringify({
                  connection: {
                    database: CONFIG.database,
                    port: 59999,
                    host: CONFIG.host,
                    user: CONFIG.user,
                  },
                })
              );
              done();
            } catch (e) {
              done(e);
            }
          });
        });

        it('should not call the connection hook for queries', async () => {
          await client.query('SELECT 0::text');
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, 1);
          assert.strictEqual(spans[0].attributes[dataAttributeName], undefined);
        });
      });

      describe('AND invalid connectionHook', () => {
        beforeEach(() => {
          create({
            connectionHook: (_span, _connectionInfo) => {
              throw 'some kind of failure!';
            },
          });
          memoryExporter.reset();
        });

        it('should not do any harm when throwing an exception', async () => {
          const diagError = sinon.spy((instrumentation as any)._diag, 'error');
          await connClient.connect();
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, 1);
          testUtils.assertSpan(
            spans[0],
            SpanKind.CLIENT,
            DEFAULT_ATTRIBUTES,
            [],
            unsetStatus
          );
          sinon.assert.calledOnce(diagError);
        });
      });

      describe('AND ignoreConnectSpans=true', () => {
        it('should not call the connection hook', async () => {
          const connectionHook = sinon.spy();
          create({
            ignoreConnectSpans: true,
            connectionHook,
          });
          memoryExporter.reset();
          await connClient.connect();
          assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);
          sinon.assert.notCalled(connectionHook);
        });
      });

      describe('AND a requestHook', () => {
        it('should not call the request hook for connect', async () => {
          const requestHook = sinon.spy();
          const connectionHook = sinon.spy();
          create({
            requestHook,
            connectionHook,
          });
          await connClient.connect();
          sinon.assert.calledOnce(connectionHook);
          sinon.assert.notCalled(requestHook);
        });
      });
    });
  });

  describe('#client.query(...)', () => {
    it('should not return a promise if callback is provided', done => {
      const res = client.query('SELECT NOW()', (err, res) => {
        assert.strictEqual(err, null);
        done();
      });
      assert.strictEqual(res, undefined, 'No promise is returned');
    });

    it('should return a promise if callback is not provided', done => {
      const resPromise = client.query('SELECT NOW()');
      resPromise
        .then(res => {
          assert.ok(res);
          done();
        })
        .catch((err: Error) => {
          assert.ok(false, err.message);
        });
    });

    it('should intercept client.query(text, callback)', done => {
      const attributes = {
        ...DEFAULT_ATTRIBUTES,
        [ATTR_DB_QUERY_TEXT]: 'SELECT NOW()',
      };
      const events: TimedEvent[] = [];
      const span = tracer.startSpan('test span');
      context.with(trace.setSpan(context.active(), span), () => {
        const res = client.query('SELECT NOW()', (err, res) => {
          assert.strictEqual(err, null);
          assert.ok(res);
          runCallbackTest(span, attributes, events);
          done();
        });
        assert.strictEqual(res, undefined, 'No promise is returned');
      });
    });

    it('should intercept client.query(text, values, callback)', done => {
      const query = 'SELECT $1::text';
      const values = ['0'];
      const attributes = {
        ...DEFAULT_ATTRIBUTES,
        [ATTR_DB_QUERY_TEXT]: query,
      };
      const events: TimedEvent[] = [];
      const span = tracer.startSpan('test span');
      context.with(trace.setSpan(context.active(), span), () => {
        const resNoPromise = client.query(query, values, (err, res) => {
          assert.strictEqual(err, null);
          assert.ok(res);
          runCallbackTest(span, attributes, events);
          done();
        });
        assert.strictEqual(resNoPromise, undefined, 'No promise is returned');
      });
    });

    it('should intercept client.query({text, callback})', done => {
      const query = 'SELECT NOW()';
      const attributes = {
        ...DEFAULT_ATTRIBUTES,
        [ATTR_DB_QUERY_TEXT]: query,
      };
      const events: TimedEvent[] = [];
      const span = tracer.startSpan('test span');
      context.with(trace.setSpan(context.active(), span), () => {
        const resNoPromise = client.query({
          text: query,
          callback: (err: Error, res: pg.QueryResult) => {
            assert.strictEqual(err, null);
            assert.ok(res);
            runCallbackTest(span, attributes, events);
            done();
          },
        } as pg.QueryConfig);
        assert.strictEqual(resNoPromise, undefined, 'No promise is returned');
      });
    });

    it('should intercept client.query({text}, callback)', done => {
      const query = 'SELECT NOW()';
      const attributes = {
        ...DEFAULT_ATTRIBUTES,
        [ATTR_DB_QUERY_TEXT]: query,
      };
      const events: TimedEvent[] = [];
      const span = tracer.startSpan('test span');
      context.with(trace.setSpan(context.active(), span), () => {
        const resNoPromise = client.query({ text: query }, (err, res) => {
          assert.strictEqual(err, null);
          assert.ok(res);
          runCallbackTest(span, attributes, events);
          done();
        });
        assert.strictEqual(resNoPromise, undefined, 'No promise is returned');
      });
    });

    it('should intercept client.query(text, values)', async () => {
      const query = 'SELECT $1::text';
      const values = ['0'];
      const attributes = {
        ...DEFAULT_ATTRIBUTES,
        [ATTR_DB_QUERY_TEXT]: query,
      };
      const events: TimedEvent[] = [];
      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        const resPromise = await client.query(query, values);
        try {
          assert.ok(resPromise);
          runCallbackTest(span, attributes, events);
        } catch (e: any) {
          assert.ok(false, e.message);
        }
      });
    });

    it('should intercept client.query({text, values})', async () => {
      const query = 'SELECT $1::text';
      const values = ['0'];
      const attributes = {
        ...DEFAULT_ATTRIBUTES,
        [ATTR_DB_QUERY_TEXT]: query,
      };
      const events: TimedEvent[] = [];
      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        const resPromise = await client.query({
          text: query,
          values: values,
        });
        try {
          assert.ok(resPromise);
          runCallbackTest(span, attributes, events);
        } catch (e: any) {
          assert.ok(false, e.message);
        }
      });
    });

    it('should intercept client.query(plan)', async () => {
      const name = 'fetch-text';
      const query = 'SELECT $1::text';
      const values = ['0'];
      const attributes = {
        ...DEFAULT_ATTRIBUTES,
        [AttributeNames.PG_PLAN]: name,
        [ATTR_DB_QUERY_TEXT]: query,
      };
      const events: TimedEvent[] = [];
      const span = tracer.startSpan('test span');

      await context.with(trace.setSpan(context.active(), span), async () => {
        try {
          const resPromise = await client.query({
            name: name,
            text: query,
            values: values,
          });
          assert.strictEqual(resPromise.command, 'SELECT');
          runCallbackTest(span, attributes, events);
        } catch (e: any) {
          assert.ok(false, e.message);
        }
      });
    });

    it('should intercept client.query(text)', async () => {
      const query = 'SELECT NOW()';
      const attributes = {
        ...DEFAULT_ATTRIBUTES,
        [ATTR_DB_QUERY_TEXT]: query,
      };
      const events: TimedEvent[] = [];
      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        try {
          const resPromise = await client.query(query);
          assert.ok(resPromise);
          runCallbackTest(span, attributes, events);
        } catch (e: any) {
          assert.ok(false, e.message);
        }
      });
    });

    describe('Check configuration enhancedDatabaseReporting:true', () => {
      const obj = { type: 'Fiat', model: '500', color: 'white' };
      const buf = Buffer.from('abc');
      const objWithToPostgres = {
        toPostgres: () => {
          return 'custom value';
        },
      };
      const query =
        'SELECT $1::text as msg1, $2::bytea as bufferParam, $3::integer as numberParam, $4::jsonb as objectParam, $5::text as objToPostgres, $6::text as msg2, $7::text as msg3';
      const values = [
        'Hello,World',
        buf,
        6,
        obj,
        objWithToPostgres,
        null,
        undefined,
      ];

      const events: TimedEvent[] = [];

      const attributes = {
        ...DEFAULT_ATTRIBUTES,
        [ATTR_DB_QUERY_TEXT]: query,
        [AttributeNames.PG_VALUES]: [
          'Hello,World',
          'abc',
          '6',
          '{"type":"Fiat","model":"500","color":"white"}',
          'custom value',
          'null',
          'null',
        ],
      };
      beforeEach(async () => {
        create({
          enhancedDatabaseReporting: true,
        });
      });

      it('When enhancedDatabaseReporting:true, values should appear as parsable array of strings', done => {
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.query(query, values, (err, res) => {
            assert.strictEqual(err, null);
            assert.ok(res);
            runCallbackTest(span, attributes, events);
            done();
          });
        });
      });

      it('should record query and values for prepared statements', done => {
        const queryConfig = {
          name: 'get_pg_tables',
          text: 'SELECT * FROM pg_tables WHERE schemaname = $1',
        };
        const values = ['public'];

        const expectedAttributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: queryConfig.text,
          [AttributeNames.PG_PLAN]: queryConfig.name,
          [AttributeNames.PG_VALUES]: values,
        };

        const events: TimedEvent[] = [];
        const span = tracer.startSpan('prepared statement span');

        context.with(trace.setSpan(context.active(), span), () => {
          const resNoPromise = (client.query as any)(
            queryConfig,
            values,
            (err: Error | null, res: any) => {
              assert.strictEqual(err, null);
              assert.ok(res);
              assert.ok(Array.isArray(res.rows));

              const spans = memoryExporter.getFinishedSpans();
              const pgSpan = spans[spans.length - 1];
              const recordedAttributes = pgSpan.attributes;

              assert.strictEqual(
                recordedAttributes[ATTR_DB_QUERY_TEXT],
                queryConfig.text
              );

              assert.ok(
                !(recordedAttributes[ATTR_DB_QUERY_TEXT] as string).includes(
                  values[0]
                ),
                'Query text should NOT contain parameter value'
              );

              assert.deepStrictEqual(
                recordedAttributes[AttributeNames.PG_VALUES],
                ['public']
              );

              runCallbackTest(span, expectedAttributes, events);
              done();
            }
          );
          assert.strictEqual(resNoPromise, undefined);
        });
      });
    });

    describe('Check configuration skipQueryTextSanitization:false', () => {
      const events: TimedEvent[] = [];

      beforeEach(() => {
        create({ skipQueryTextSanitization: false });
      });

      afterEach(() => {
        create({});
      });

      it('leaves a fully parameterized query unchanged', done => {
        const query = 'SELECT $1::text as msg';
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: query,
        };
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.query(query, ['hello'], (err, res) => {
            assert.strictEqual(err, null);
            assert.strictEqual(res.rows[0].msg, 'hello');
            runCallbackTest(span, attributes, events);
            done();
          });
        });
      });

      it('does not sanitize a literal that accompanies parameter placeholders', done => {
        const query = "SELECT $1::text as msg, 'literal' as note";
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: query,
        };
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.query(query, ['hello'], (err, res) => {
            assert.strictEqual(err, null);
            assert.strictEqual(res.rows[0].msg, 'hello');
            assert.strictEqual(res.rows[0].note, 'literal');
            runCallbackTest(span, attributes, events);
            done();
          });
        });
      });

      it('sanitizes a query passed an empty values array', done => {
        // The shape a wrapper such as `query(text, params = [])` produces for
        // every call it forwards, including the concatenated ones.
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: 'SELECT ? as msg',
        };
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.query("SELECT 'hunter2' as msg", [], (err, res) => {
            assert.strictEqual(err, null);
            assert.strictEqual(res.rows[0].msg, 'hunter2');

            const [pgSpan] = memoryExporter.getFinishedSpans();
            assert.ok(
              !(pgSpan.attributes[ATTR_DB_QUERY_TEXT] as string).includes(
                'hunter2'
              ),
              'query text should not contain the literal'
            );
            runCallbackTest(span, attributes, events);
            done();
          });
        });
      });

      it('sanitizes a literal in a static query', done => {
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: 'SELECT ? as msg',
        };
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.query("SELECT 'hunter2' as msg", (err, res) => {
            assert.strictEqual(err, null);
            assert.strictEqual(res.rows[0].msg, 'hunter2');

            const [pgSpan] = memoryExporter.getFinishedSpans();
            assert.ok(
              !(pgSpan.attributes[ATTR_DB_QUERY_TEXT] as string).includes(
                'hunter2'
              ),
              'query text should not contain the literal'
            );
            runCallbackTest(span, attributes, events);
            done();
          });
        });
      });

      it('drops a comment from the query text', done => {
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: 'SELECT ? as n',
        };
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.query('SELECT 42 as n -- secret', (err, res) => {
            assert.strictEqual(err, null);
            assert.ok(res);
            runCallbackTest(span, attributes, events);
            done();
          });
        });
      });

      it('sanitizes the text of a prepared statement but keeps its name', done => {
        const queryConfig = {
          name: 'sanitize_test',
          text: "SELECT * FROM pg_tables WHERE schemaname = 'public'",
        };
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: 'SELECT * FROM pg_tables WHERE schemaname = ?',
          [AttributeNames.PG_PLAN]: queryConfig.name,
        };
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.query(queryConfig, (err, res) => {
            assert.strictEqual(err, null);
            assert.ok(Array.isArray(res.rows));
            runCallbackTest(span, attributes, events);
            done();
          });
        });
      });

      it('applies a custom hook without changing the query sent to the server', async () => {
        create({
          skipQueryTextSanitization: false,
          queryTextSanitizationHook: () => 'REDACTED',
        });

        const query = "SELECT 'hunter2' as msg";
        const span = tracer.startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          const res = await client.query(query);
          assert.strictEqual(res.rows[0].msg, 'hunter2');

          const [pgSpan] = memoryExporter.getFinishedSpans();
          assert.strictEqual(pgSpan.attributes[ATTR_DB_QUERY_TEXT], 'REDACTED');

          // Sanitization is a telemetry concern only; the statement on the wire is
          // whatever the application passed.
          const executedQueries = getExecutedQueries();
          assert.strictEqual(executedQueries.length, 1);
          assert.strictEqual(executedQueries[0].text, query);
        });
      });

      it('omits the query text when the hook throws, without failing the query', async () => {
        create({
          skipQueryTextSanitization: false,
          queryTextSanitizationHook: () => {
            throw new Error('hook failure');
          },
        });

        const span = tracer.startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          const res = await client.query("SELECT 'hunter2' as msg");
          assert.strictEqual(res.rows[0].msg, 'hunter2');

          const [pgSpan] = memoryExporter.getFinishedSpans();
          assert.strictEqual(
            pgSpan.attributes[ATTR_DB_QUERY_TEXT],
            undefined,
            'query text should be omitted rather than fall back to the raw text'
          );
          assert.deepStrictEqual(pgSpan.attributes, DEFAULT_ATTRIBUTES);
        });
      });

      it('does not record the sqlcommenter comment it appends to the wire query', async () => {
        create({
          skipQueryTextSanitization: false,
          addSqlCommenterCommentToQueries: true,
        });

        const span = tracer.startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          await client.query("SELECT 'hunter2' as msg");

          const [pgSpan] = memoryExporter.getFinishedSpans();
          assert.strictEqual(
            pgSpan.attributes[ATTR_DB_QUERY_TEXT],
            'SELECT ? as msg'
          );

          const executedQueries = getExecutedQueries();
          assert.strictEqual(executedQueries.length, 1);
          assert.ok(
            executedQueries[0].text?.includes('traceparent'),
            'the query sent to the server should carry the comment'
          );
        });
      });

      it('still records raw values when enhancedDatabaseReporting is also enabled', done => {
        create({
          skipQueryTextSanitization: false,
          enhancedDatabaseReporting: true,
        });

        const query = 'SELECT $1::text as msg';
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: query,
          [AttributeNames.PG_VALUES]: ['hello'],
        };
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.query(query, ['hello'], (err, res) => {
            assert.strictEqual(err, null);
            assert.ok(res);
            runCallbackTest(span, attributes, events);
            done();
          });
        });
      });
    });

    describe('Check configuration skipQueryTextSanitization default', () => {
      afterEach(() => {
        create({});
      });

      it('sanitizes a literal by default', done => {
        const query = "SELECT 'hunter2' as msg";
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: 'SELECT ? as msg',
        };
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.query(query, (err, res) => {
            assert.strictEqual(err, null);
            assert.ok(res);
            runCallbackTest(span, attributes, []);
            done();
          });
        });
      });

      it('records a literal verbatim when skipQueryTextSanitization is true', done => {
        create({ skipQueryTextSanitization: true });
        const query = "SELECT 'hunter2' as msg";
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: query,
        };
        const span = tracer.startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          client.query(query, (err, res) => {
            assert.strictEqual(err, null);
            assert.ok(res);
            runCallbackTest(span, attributes, []);
            done();
          });
        });
      });
    });

    describe('when specifying a requestHook configuration', () => {
      const dataAttributeName = 'pg_data';
      const query = 'SELECT 0::text';
      // db.query.text is sanitized by default, so the recorded attribute
      // differs from the raw text the driver and the hook receive.
      const sanitizedQuery = 'SELECT ?::text';
      const events: TimedEvent[] = [];

      // these are the attributes that we'd expect would end up on the final
      // span if there is no requestHook.
      const attributes = {
        ...DEFAULT_ATTRIBUTES,
        [ATTR_DB_QUERY_TEXT]: sanitizedQuery,
      };

      // These are the attributes we expect on the span after the requestHook
      // has run. We set up the hook to just add to the span a stringified
      // version of the args it receives (which is an easy way to assert both
      // that the proper args were passed and that the hook was called).
      const attributesAfterHook = {
        ...attributes,
        [dataAttributeName]: stringify({
          connection: {
            database: CONFIG.database,
            port: CONFIG.port,
            host: CONFIG.host,
            user: CONFIG.user,
          },
          query: { text: query },
        }),
      };

      describe('AND valid requestHook', () => {
        beforeEach(async () => {
          create({
            enhancedDatabaseReporting: true,
            requestHook: (span, requestInfo) => {
              span.setAttribute(dataAttributeName, stringify(requestInfo));
            },
          });
        });

        it('should attach request hook data to resulting spans for query with callback ', done => {
          const span = tracer.startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const res = client.query(query, (err, res) => {
              assert.strictEqual(err, null);
              assert.ok(res);
              runCallbackTest(span, attributesAfterHook, events);
              done();
            });
            assert.strictEqual(res, undefined, 'No promise is returned');
          });
        });

        it('should attach request hook data to resulting spans for query returning a Promise', async () => {
          const span = tracer.startSpan('test span');
          await context.with(
            trace.setSpan(context.active(), span),
            async () => {
              const resPromise = await client.query({ text: query });
              try {
                assert.ok(resPromise);
                runCallbackTest(span, attributesAfterHook, events);
              } catch (e: any) {
                assert.ok(false, e.message);
              }
            }
          );
        });
      });

      describe('AND invalid requestHook', () => {
        beforeEach(async () => {
          create({
            enhancedDatabaseReporting: true,
            requestHook: (_span, _requestInfo) => {
              throw 'some kind of failure!';
            },
          });
        });

        it('should not do any harm when throwing an exception', done => {
          const span = tracer.startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const res = client.query(query, (err, res) => {
              assert.strictEqual(err, null);
              assert.ok(res);
              runCallbackTest(span, attributes, events);
              done();
            });
            assert.strictEqual(res, undefined, 'No promise is returned');
          });
        });
      });
    });

    describe('when specifying a responseHook configuration', () => {
      const dataAttributeName = 'pg_data';
      const query = 'SELECT 0::text';
      // db.query.text is sanitized by default, so the recorded attribute
      // differs from the raw text the driver receives.
      const sanitizedQuery = 'SELECT ?::text';
      const events: TimedEvent[] = [];

      describe('AND valid responseHook', () => {
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: sanitizedQuery,
          [dataAttributeName]: '{"rowCount":1}',
        };
        beforeEach(async () => {
          create({
            enhancedDatabaseReporting: true,
            responseHook: (
              span: Span,
              responseInfo: PgResponseHookInformation
            ) =>
              span.setAttribute(
                dataAttributeName,
                JSON.stringify({ rowCount: responseInfo?.data.rowCount })
              ),
          });
        });

        it('should attach response hook data to resulting spans for query with callback ', done => {
          const span = tracer.startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const res = client.query(query, (err, res) => {
              assert.strictEqual(err, null);
              assert.ok(res);
              runCallbackTest(span, attributes, events);
              done();
            });
            assert.strictEqual(res, undefined, 'No promise is returned');
          });
        });

        it('should attach response hook data to resulting spans for query returning a Promise', async () => {
          const attributes = {
            ...DEFAULT_ATTRIBUTES,
            [ATTR_DB_QUERY_TEXT]: sanitizedQuery,
            [dataAttributeName]: '{"rowCount":1}',
          };

          const span = tracer.startSpan('test span');
          await context.with(
            trace.setSpan(context.active(), span),
            async () => {
              const resPromise = await client.query({
                text: query,
              });
              try {
                assert.ok(resPromise);
                runCallbackTest(span, attributes, events);
              } catch (e: any) {
                assert.ok(false, e.message);
              }
            }
          );
        });
      });

      describe('AND invalid responseHook', () => {
        const attributes = {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_QUERY_TEXT]: sanitizedQuery,
        };

        beforeEach(async () => {
          create({
            enhancedDatabaseReporting: true,
            responseHook: (
              span: Span,
              responseInfo: PgResponseHookInformation
            ) => {
              throw 'some kind of failure!';
            },
          });
        });

        it('should not do any harm when throwing an exception', done => {
          const span = tracer.startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const res = client.query(query, (err, res) => {
              assert.strictEqual(err, null);
              assert.ok(res);
              runCallbackTest(span, attributes, events);
              done();
            });
            assert.strictEqual(res, undefined, 'No promise is returned');
          });
        });
      });
    });

    it('should handle the same callback being given to multiple client.query()s', done => {
      let events = 0;
      const parent = tracer.startSpan('parent');

      const queryHandler = (err?: Error, res?: pg.QueryResult) => {
        const span = trace.getSpan(context.active());
        assert.deepStrictEqual(span!.spanContext(), parent.spanContext());
        if (err) {
          throw err;
        }
        events += 1;
        if (events === 7) {
          done();
        }
      };

      const config = {
        text: 'SELECT NOW()',
        callback: queryHandler,
      };

      context.with(trace.setSpan(context.active(), parent), () => {
        client.query(config.text, config.callback); // 1
        client.query(config); // 2
        client.query(config.text, queryHandler); // 3
        client.query(config.text, queryHandler); // 4
        client
          .query(config.text)
          .then(result => queryHandler(undefined, result))
          .catch(err => queryHandler(err)); // 5
        client.query(config); // 6
        client.query(config); // 7
      });
    });

    it('should preserve correct context even when using the same callback in client.query()', done => {
      const spans = [tracer.startSpan('span 1'), tracer.startSpan('span 2')];
      const currentSpans: (Span | undefined)[] = [];
      const queryHandler = () => {
        currentSpans.push(trace.getSpan(context.active()));
        if (currentSpans.length === 2) {
          assert.deepStrictEqual(currentSpans, spans);
          done();
        }
      };

      context.with(trace.setSpan(context.active(), spans[0]), () => {
        client.query('SELECT NOW()', queryHandler);
      });
      context.with(trace.setSpan(context.active(), spans[1]), () => {
        client.query('SELECT NOW()', queryHandler);
      });
    });

    it('should preserve correct context even when using the same promise resolver in client.query()', done => {
      const spans = [tracer.startSpan('span 1'), tracer.startSpan('span 2')];
      const currentSpans: (Span | undefined)[] = [];
      const queryHandler = () => {
        currentSpans.push(trace.getSpan(context.active()));
        if (currentSpans.length === 2) {
          assert.deepStrictEqual(currentSpans, spans);
          done();
        }
      };

      context.with(trace.setSpan(context.active(), spans[0]), () => {
        client.query('SELECT NOW()').then(queryHandler);
      });
      context.with(trace.setSpan(context.active(), spans[1]), () => {
        client.query('SELECT NOW()').then(queryHandler);
      });
    });

    it('should not add sqlcommenter comment when flag is not specified', async () => {
      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        try {
          const query = 'SELECT NOW()';
          const resPromise = await client.query(query);
          assert.ok(resPromise);

          const [span] = memoryExporter.getFinishedSpans();
          assert.ok(span);

          const executedQueries = getExecutedQueries();
          assert.equal(executedQueries.length, 1);
          assert.equal(executedQueries[0].text, query);
        } catch (e: any) {
          assert.ok(false, e.message);
        }
      });
    });

    it('should not add sqlcommenter comment with client.query({text, callback}) when flag is not specified', done => {
      const span = tracer.startSpan('test span');
      context.with(trace.setSpan(context.active(), span), () => {
        const query = 'SELECT NOW()';
        client.query({
          text: query,
          callback: (err: Error, res: pg.QueryResult) => {
            assert.strictEqual(err, null);
            assert.ok(res);

            const [span] = memoryExporter.getFinishedSpans();
            assert.ok(span);

            const executedQueries = getExecutedQueries();
            assert.equal(executedQueries.length, 1);
            assert.equal(executedQueries[0].text, query);
            done();
          },
        } as pg.QueryConfig);
      });
    });

    it('should add sqlcommenter comment when addSqlCommenterCommentToQueries=true is specified', async () => {
      instrumentation.setConfig({
        addSqlCommenterCommentToQueries: true,
      });

      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        try {
          const query = 'SELECT NOW()';
          const resPromise = await client.query(query);
          assert.ok(resPromise);

          const [span] = memoryExporter.getFinishedSpans();
          const commentedQuery = addSqlCommenterComment(
            trace.wrapSpanContext(span.spanContext()),
            query
          );

          const executedQueries = getExecutedQueries();
          assert.equal(executedQueries.length, 1);
          assert.equal(executedQueries[0].text, commentedQuery);
          assert.notEqual(query, commentedQuery);
        } catch (e: any) {
          assert.ok(false, e.message);
        }
      });
    });

    it('should add sqlcommenter comment when addSqlCommenterCommentToQueries=true is specified with client.query({text, callback})', done => {
      instrumentation.setConfig({
        addSqlCommenterCommentToQueries: true,
      });

      const span = tracer.startSpan('test span');
      context.with(trace.setSpan(context.active(), span), () => {
        const query = 'SELECT NOW()';
        client.query({
          text: query,
          callback: (err: Error, res: pg.QueryResult) => {
            assert.strictEqual(err, null);
            assert.ok(res);

            const [span] = memoryExporter.getFinishedSpans();
            const commentedQuery = addSqlCommenterComment(
              trace.wrapSpanContext(span.spanContext()),
              query
            );

            const executedQueries = getExecutedQueries();
            assert.equal(executedQueries.length, 1);
            assert.equal(executedQueries[0].text, commentedQuery);
            assert.notEqual(query, commentedQuery);
            done();
          },
        } as pg.QueryConfig);
      });
    });

    it('should add sqlcommenter comment when addSqlCommenterCommentToQueries=true is specified with name undefined', async () => {
      instrumentation.setConfig({
        addSqlCommenterCommentToQueries: true,
      });

      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        try {
          const query = 'SELECT NOW()';
          const resPromise = await client.query({
            text: query,
            name: undefined,
          });
          assert.ok(resPromise);

          const [span] = memoryExporter.getFinishedSpans();
          const commentedQuery = addSqlCommenterComment(
            trace.wrapSpanContext(span.spanContext()),
            query
          );

          const executedQueries = getExecutedQueries();
          assert.equal(executedQueries.length, 1);
          assert.equal(executedQueries[0].text, commentedQuery);
          assert.notEqual(query, commentedQuery);
        } catch (e: any) {
          assert.ok(false, e.message);
        }
      });
    });

    it('should not add sqlcommenter comment when addSqlCommenterCommentToQueries=true is specified with a prepared statement', async () => {
      instrumentation.setConfig({
        addSqlCommenterCommentToQueries: true,
      });

      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        try {
          const query = 'SELECT NOW()';
          const resPromise = await client.query({
            text: query,
            name: 'prepared sqlcommenter',
          });
          assert.ok(resPromise);

          const [span] = memoryExporter.getFinishedSpans();
          assert.ok(span);

          const executedQueries = getExecutedQueries();
          assert.equal(executedQueries.length, 1);
          assert.equal(executedQueries[0].text, query);
        } catch (e: any) {
          assert.ok(false, e.message);
        }
      });
    });

    it('should not generate traces for client.query() when requireParentSpan=true is specified', done => {
      instrumentation.setConfig({
        requireParentSpan: true,
      });
      memoryExporter.reset();
      client.query('SELECT NOW()', (err, res) => {
        assert.strictEqual(err, null);
        assert.ok(res);
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 0);
        done();
      });
    });

    it('should generate traces for SQL template literal objects ', async () => {
      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        // Mock SQLStatement from sql-template-strings library
        class SQLStatement {
          strings: string[];
          values: any[];

          constructor(strings: string[], values: any[]) {
            this.strings = strings;
            this.values = values;
          }

          get text(): string {
            return this.strings.reduce(
              (prev: string, curr: string, i: number) => prev + '$' + i + curr
            );
          }
        }

        const name = 'pg_tables';
        const sqlQuery = new SQLStatement(
          ['SELECT * FROM information_schema.tables WHERE table_name = ', ''],
          [name]
        );
        const resPromise = await client.query(sqlQuery);
        assert.ok(resPromise);

        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1);
        const pgSpan = spans[0];

        assert.strictEqual(pgSpan.name, 'pg.query:SELECT otel_pg_database');
        assert.strictEqual(
          pgSpan.attributes[ATTR_DB_QUERY_TEXT],
          'SELECT * FROM information_schema.tables WHERE table_name = $1'
        );

        const executedQueries = getExecutedQueries();
        assert.ok(executedQueries.length > 0);
        assert.strictEqual(
          executedQueries[executedQueries.length - 1].text,
          'SELECT * FROM information_schema.tables WHERE table_name = $1'
        );
      });
    });

    it('should generate traces for SQL template literals with added comments', async () => {
      instrumentation.setConfig({
        addSqlCommenterCommentToQueries: true,
      });

      const span = tracer.startSpan('test span');

      await context.with(trace.setSpan(context.active(), span), async () => {
        // Mock SQLStatement from sql-template-strings library
        class SQLStatement {
          strings: string[];
          values: any[];

          constructor(strings: string[], values: any[]) {
            this.strings = strings;
            this.values = values;
          }

          get text(): string {
            return this.strings.reduce(
              (prev: string, curr: string, i: number) => prev + '$' + i + curr
            );
          }
        }
        const tableName = 'pg_tables';
        const sqlQuery = new SQLStatement(
          ['SELECT * FROM information_schema.tables WHERE table_name = ', ''],
          [tableName]
        );

        const res = await client.query(sqlQuery);
        assert.ok(res);

        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1);
        const pgSpan = spans[0];

        const commentedQuery = addSqlCommenterComment(
          trace.wrapSpanContext(pgSpan.spanContext()),
          sqlQuery.text
        );
        const executedQueries = getExecutedQueries();
        assert.ok(executedQueries.length > 0);
        const lastQuery = executedQueries[executedQueries.length - 1];
        assert.strictEqual(lastQuery.text, commentedQuery);
      });
    });
  });

  describe('enableTraceContextPropagation', () => {
    function expectedSetApplicationName(span: { spanContext(): any }) {
      const sc = span.spanContext();
      const traceparent = `00-${sc.traceId}-${sc.spanId}-0${Number(sc.traceFlags || 0).toString(16)}`;
      return `SET application_name = '${traceparent}'`;
    }

    it('should not send SET application_name when enableTraceContextPropagation is not specified', async () => {
      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        const query = 'SELECT NOW()';
        const res = await client.query(query);
        assert.ok(res);

        const executedQueries = getExecutedQueries();
        assert.equal(executedQueries.length, 1);
        assert.equal(executedQueries[0].text, query);
      });
    });

    it('should send SET application_name before the user query when enableTraceContextPropagation=true', async () => {
      instrumentation.setConfig({
        enableTraceContextPropagation: true,
      });

      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        const query = 'SELECT NOW()';
        const res = await client.query(query);
        assert.ok(res);

        const executedQueries = getExecutedQueries();
        assert.equal(
          executedQueries.length,
          2,
          'Expected 2 queries: SET application_name + user query'
        );

        const [querySpan] = memoryExporter.getFinishedSpans();

        assert.equal(
          executedQueries[0].text,
          expectedSetApplicationName(querySpan),
          'SET application_name should contain the exact traceparent of the query span'
        );

        assert.equal(executedQueries[1].text, query);
      });
    });

    it('should set application_name for prepared statements', async () => {
      instrumentation.setConfig({
        enableTraceContextPropagation: true,
      });

      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        const res = await client.query({
          name: 'prepared-trace-ctx',
          text: 'SELECT $1::text',
          values: ['hello'],
        });
        assert.ok(res);

        const executedQueries = getExecutedQueries();
        assert.equal(
          executedQueries.length,
          2,
          'Expected 2 queries: SET application_name + prepared statement'
        );
        const [querySpan] = memoryExporter.getFinishedSpans();
        assert.equal(
          executedQueries[0].text,
          expectedSetApplicationName(querySpan),
          'SET application_name should contain exact traceparent before prepared statement'
        );
        assert.equal(executedQueries[1].text, 'SELECT $1::text');
      });
    });

    it('should work together with addSqlCommenterCommentToQueries', async () => {
      instrumentation.setConfig({
        enableTraceContextPropagation: true,
        addSqlCommenterCommentToQueries: true,
      });

      const span = tracer.startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        const query = 'SELECT NOW()';
        const res = await client.query(query);
        assert.ok(res);

        const executedQueries = getExecutedQueries();
        assert.equal(
          executedQueries.length,
          2,
          'Expected 2 queries: SET application_name + commented query'
        );

        const [querySpan] = memoryExporter.getFinishedSpans();
        assert.equal(
          executedQueries[0].text,
          expectedSetApplicationName(querySpan),
          'First query should be SET application_name with exact traceparent'
        );

        // Second should have SQL Commenter comment appended
        assert.ok(
          executedQueries[1].text?.includes('/*'),
          'User query should have SQL Commenter comment'
        );
        assert.ok(
          executedQueries[1].text?.startsWith('SELECT NOW()'),
          'User query should start with original text'
        );
      });
    });

    it('should set correct application_name for concurrent queries on the same connection', async () => {
      instrumentation.setConfig({
        enableTraceContextPropagation: true,
      });

      // Fire 3 queries concurrently without awaiting each individually.
      // All 6 items (3x SET + 3x query) are pushed synchronously into
      // pg's queryQueue, and we verify they are correctly paired.
      const results = await Promise.all([
        context.with(
          trace.setSpan(context.active(), tracer.startSpan('span-A')),
          () => client.query('SELECT 1 AS a')
        ),
        context.with(
          trace.setSpan(context.active(), tracer.startSpan('span-B')),
          () => client.query('SELECT 2 AS b')
        ),
        context.with(
          trace.setSpan(context.active(), tracer.startSpan('span-C')),
          () => client.query('SELECT 3 AS c')
        ),
      ]);

      assert.ok(results[0]);
      assert.ok(results[1]);
      assert.ok(results[2]);

      const executedQueries = getExecutedQueries();
      assert.equal(
        executedQueries.length,
        6,
        'Expected 6 queries: 3x SET + 3x user query'
      );

      const finishedSpans = memoryExporter.getFinishedSpans();
      assert.equal(finishedSpans.length, 3, 'Expected 3 query spans');

      // Verify correct pairing: SET-A, Q-A, SET-B, Q-B, SET-C, Q-C
      // Each SET should match the exact traceparent of its corresponding query span.
      for (let i = 0; i < 3; i++) {
        const setQuery = executedQueries[i * 2];
        const userQuery = executedQueries[i * 2 + 1];

        assert.equal(
          setQuery.text,
          expectedSetApplicationName(finishedSpans[i]),
          `Query ${i * 2} should be SET application_name with exact traceparent for span ${i}`
        );
        assert.ok(
          !userQuery.text?.startsWith('SET application_name'),
          `Query ${i * 2 + 1} should be the user query, not SET`
        );
      }
    });
  });

  describe('exception event recording', () => {
    const assertExceptionEvents = (pgSpan: any) => {
      assert.strictEqual(
        pgSpan.status.code,
        SpanStatusCode.ERROR,
        'Span should have ERROR status'
      );

      const exceptionEvents = pgSpan.events.filter(
        (e: { name: string }) => e.name === 'exception'
      );
      assert.ok(
        exceptionEvents.length > 0,
        'Expected at least one exception event'
      );

      exceptionEvents.forEach((err: { attributes: any }) => {
        const attrs = err.attributes!;
        assert.ok(attrs['exception.message'], 'Expected exception.message');
        const code = '42P01';
        assert.ok(
          attrs['exception.message'].includes(code),
          `Expected exception.message to include error code ${code}`
        );
      });
    };

    // The server quotes the offending value in its error message, and the
    // statement has no whitespace after its keyword, so the literal has a way
    // into the status and the span name as well as the query text.
    const FAILING_QUERY = "SELECT'hunter2'::int";
    const assertLiteralNotRecorded = () => {
      const [pgSpan] = memoryExporter.getFinishedSpans();
      const { name, attributes, status, events } = pgSpan;
      assert.strictEqual(status.code, SpanStatusCode.ERROR);
      assert.ok(status.message?.includes('22P02'), status.message);
      const recorded = JSON.stringify({ name, attributes, status, events });
      assert.ok(!/hunter2/i.test(recorded), recorded);
    };

    it('should not record a literal from a failed query (callback)', done => {
      client.query(FAILING_QUERY, err => {
        try {
          assert.ok(err.message.includes('hunter2'));
          assertLiteralNotRecorded();
          done();
        } catch (e) {
          done(e);
        }
      });
    });

    it('should not record a literal from a failed query (promise)', async () => {
      await assert.rejects(client.query(FAILING_QUERY), /hunter2/);
      assertLiteralNotRecorded();
    });

    it('should record exceptions as events on spans for a query to a nonexistent table (callback)', done => {
      client.query('SELECT foo FROM nonexistent_table', err => {
        assert.notEqual(err, null, 'Expected query to throw an error');

        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1, 'Expected one finished span');
        const pgSpan = spans[0];

        assertExceptionEvents(pgSpan);

        memoryExporter.reset();
        done();
      });
    });

    it('should record exceptions as events on spans for a query to a nonexistent table (promise)', async () => {
      try {
        await client.query('SELECT foo FROM nonexistent_table');
        assert.fail('Expected query to throw an error');
      } catch {
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1, 'Expected one finished span');
        const pgSpan = spans[0];

        assertExceptionEvents(pgSpan);

        memoryExporter.reset();
      }
    });
  });

  describe('pg metrics', () => {
    let metricReader: testUtils.TestMetricReader;

    beforeEach(() => {
      metricReader = testUtils.initMeterProvider(instrumentation);
    });

    it('should generate db.client.operation.duration metric', done => {
      client.query('SELECT NOW()', async (_, ret) => {
        try {
          assert.ok(ret, 'query should be executed');

          const { resourceMetrics, errors } = await metricReader.collect();
          assert.deepEqual(
            errors,
            [],
            'expected no errors from the callback during metric collection'
          );

          const metrics = resourceMetrics.scopeMetrics[0].metrics;
          assert.strictEqual(
            metrics[0].descriptor.name,
            METRIC_DB_CLIENT_OPERATION_DURATION
          );
          assert.strictEqual(
            metrics[0].descriptor.description,
            'Duration of database client operations.'
          );
          const dataPoint = metrics[0].dataPoints[0];
          assert.strictEqual(
            dataPoint.attributes[ATTR_DB_SYSTEM_NAME],
            DB_SYSTEM_NAME_VALUE_POSTGRESQL
          );
          assert.strictEqual(
            dataPoint.attributes[ATTR_DB_OPERATION_NAME],
            'SELECT'
          );
          assert.strictEqual(dataPoint.attributes[ATTR_ERROR_TYPE], undefined);

          const v = (dataPoint as DataPoint<Histogram>).value;
          v.min = v.min ? v.min : 0;
          v.max = v.max ? v.max : 0;
          assert.equal(
            v.min > 0,
            true,
            'expect min value for Histogram to be greater than 0'
          );
          assert.equal(
            v.max > 0,
            true,
            'expect max value for Histogram to be greater than 0'
          );
          done();
        } catch (e) {
          // An assertion failing inside this async callback would otherwise
          // surface as a timeout instead of the actual error.
          done(e);
        }
      });
    });

    it('should separate failed and successful Promise query duration metrics', async () => {
      create();
      await assert.rejects(
        client.query('SELECT foo FROM nonexistent_table'),
        (error: Error & { code: string }) => error.code === '42P01'
      );
      await client.query('SELECT NOW()');

      const { resourceMetrics, errors } = await metricReader.collect();
      assert.deepEqual(
        errors,
        [],
        'expected no errors during metric collection'
      );
      const metric = resourceMetrics.scopeMetrics
        .flatMap(scope => scope.metrics)
        .find(
          metric =>
            metric.descriptor.name === METRIC_DB_CLIENT_OPERATION_DURATION
        );
      assert.ok(metric, 'expected query duration metric');
      assert.strictEqual(metric.dataPoints.length, 2);
      for (const errorType of ['42P01', undefined]) {
        const dataPoint: DataPoint<Histogram> | undefined = (
          metric.dataPoints as DataPoint<Histogram>[]
        ).find(point => point.attributes[ATTR_ERROR_TYPE] === errorType);
        assert.ok(dataPoint, `expected metric with error.type=${errorType}`);
        assert.deepStrictEqual(dataPoint.attributes, {
          ...DEFAULT_ATTRIBUTES,
          [ATTR_DB_OPERATION_NAME]: 'SELECT',
          ...(errorType ? { [ATTR_ERROR_TYPE]: errorType } : {}),
        });
        assert.strictEqual(dataPoint.value.count, 1);
      }
      assert.strictEqual(getExecutedQueries().length, 2);
    });

    it('should generate db.client.operation.duration metric with error attribute', done => {
      client.query('SELECT foo from bar', async (err, ret) => {
        try {
          assert.notEqual(err, null);
          const { resourceMetrics, errors } = await metricReader.collect();
          assert.deepEqual(
            errors,
            [],
            'expected no errors from the callback during metric collection'
          );

          const metrics = resourceMetrics.scopeMetrics[0].metrics;
          assert.strictEqual(
            metrics[0].descriptor.name,
            METRIC_DB_CLIENT_OPERATION_DURATION
          );
          assert.strictEqual(
            metrics[0].descriptor.description,
            'Duration of database client operations.'
          );
          const dataPoint = metrics[0].dataPoints[0];
          assert.strictEqual(
            dataPoint.attributes[ATTR_DB_SYSTEM_NAME],
            DB_SYSTEM_NAME_VALUE_POSTGRESQL
          );
          assert.strictEqual(
            dataPoint.attributes[ATTR_DB_OPERATION_NAME],
            'SELECT'
          );
          assert.strictEqual(dataPoint.attributes[ATTR_ERROR_TYPE], '42P01');

          const v = (dataPoint as DataPoint<Histogram>).value;
          v.min = v.min ? v.min : 0;
          v.max = v.max ? v.max : 0;
          assert.equal(
            v.min > 0,
            true,
            'expect min value for Histogram to be greater than 0'
          );
          assert.equal(
            v.max > 0,
            true,
            'expect max value for Histogram to be greater than 0'
          );
          done();
        } catch (e) {
          // An assertion failing inside this async callback would otherwise
          // surface as a timeout instead of the actual error.
          done(e);
        }
      });
    });
  });
});

describe('pg (ESM)', () => {
  const testPostgres = process.env.RUN_POSTGRES_TESTS;
  const shouldTest = testPostgres; // Skips these tests if false (default)

  before(function () {
    const skip = () => {
      // this.skip() workaround
      // https://github.com/mochajs/mocha/issues/2683#issuecomment-375629901
      this.test!.parent!.pending = true;
      this.skip();
    };

    if (!shouldTest) {
      skip();
    }
  });

  it('should work with ESM usage', async () => {
    await testUtils.runTestFixture({
      cwd: __dirname,
      argv: ['fixtures/use-pg.mjs'],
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

        assert.strictEqual(spans.length, 3);

        assert.strictEqual(spans[0].name, 'pg.connect');
        assert.strictEqual(spans[0].kind, 3);
        assert.strictEqual(spans[1].name, 'test-span');
        assert.strictEqual(spans[1].kind, 1);
        assert.strictEqual(spans[2].name, 'pg.query:SELECT otel_pg_database');
        assert.strictEqual(spans[2].kind, 3);
      },
    });
  });
});

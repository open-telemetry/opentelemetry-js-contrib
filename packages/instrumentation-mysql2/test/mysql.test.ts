/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as semver from 'semver';
import { Duplex, PassThrough } from 'stream';
import { context, trace, SpanStatusCode } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import * as testUtils from '@opentelemetry/contrib-test-utils';
import {
  TracerProvider,
  InMemorySpanExporter,
  ReadableSpan,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace';
import * as assert from 'assert';
import { MySQL2Instrumentation, MySQL2InstrumentationConfig } from '../src';

const LIB_VERSION = testUtils.getPackageVersion('mysql2');
const port = Number(process.env.MYSQL_PORT) || 13306;
const database = process.env.MYSQL_DATABASE || 'test_db';
const host = process.env.MYSQL_HOST || '127.0.0.1';
const user = process.env.MYSQL_USER || 'otel';
const password = process.env.MYSQL_PASSWORD || 'secret';
const rootPassword = process.env.MYSQL_ROOT_PASSWORD || 'rootpw';

const instrumentation = new MySQL2Instrumentation();
instrumentation.enable();
instrumentation.disable();

import type { Connection, Pool, PoolCluster, RowDataPacket } from 'mysql2';
import * as mysql2Lib from 'mysql2';
import {
  createConnection,
  createPool,
  createPoolCluster,
  format,
} from 'mysql2';
import type {
  Connection as ConnectionAsync,
  createConnection as createConnectionAsync,
} from 'mysql2/promise';
import {
  ATTR_DB_NAMESPACE,
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_SYSTEM_NAME,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  DB_SYSTEM_NAME_VALUE_MYSQL,
} from '@opentelemetry/semantic-conventions';

interface Result extends RowDataPacket {
  solution: number;
}

// Helper function to setup the database
const execPromise = (conn: Connection, command: string) => {
  return new Promise<void>((res, rej) => {
    conn.execute(command, err => {
      if (err) rej(err);
      else res();
    });
  });
};

describe('mysql2', () => {
  // assumes local mysql db is already available in CI or
  // using `npm run test-services:start` script
  const shouldTest = process.env.RUN_MYSQL_TESTS;

  before(async function () {
    const connection = createConnection({
      port,
      user: 'root',
      host,
      password: rootPassword,
      database,
    });
    try {
      await execPromise(connection, "SET GLOBAL log_output='TABLE'");
      await execPromise(connection, 'SET GLOBAL general_log = 1');
    } catch (execErr) {
      console.error('MySQL seup error: ', execErr);
      this.skip();
    } finally {
      connection.end();
    }
  });

  describe('callback API', () => {
    let contextManager: AsyncLocalStorageContextManager;
    const memoryExporter = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
    });

    let connection: Connection;
    let rootConnection: Connection;
    let pool: Pool;
    let poolCluster: PoolCluster;

    const getLastQueries = (count: number) =>
      new Promise<string[]>(res => {
        const queries: string[] = [];
        const query = rootConnection.query({
          sql: "SELECT * FROM mysql.general_log WHERE command_type = 'Query' ORDER BY event_time DESC LIMIT ? OFFSET 1",
          values: [count],
        });

        query.on('result', (row: { argument: string | Buffer }) => {
          if (typeof row.argument === 'string') {
            queries.push(row.argument);
          } else {
            queries.push(row.argument.toString('utf-8'));
          }
        });
        query.on('end', () => res(queries));
      });

    before(function (done) {
      if (!shouldTest) {
        // this.skip() workaround
        // https://github.com/mochajs/mocha/issues/2683#issuecomment-375629901
        this.test!.parent!.pending = true;
        this.skip();
      }
      rootConnection = createConnection({
        port,
        user: 'root',
        host,
        password: rootPassword,
        database,
      });
      done();
    });

    after(function (done) {
      rootConnection.end(() => {
        done();
      });
    });

    beforeEach(() => {
      instrumentation.disable();
      contextManager = new AsyncLocalStorageContextManager().enable();
      context.setGlobalContextManager(contextManager);
      instrumentation.setTracerProvider(provider);
      instrumentation.enable();
      connection = createConnection({
        port,
        user,
        host,
        password,
        database,
      });
      pool = createPool({
        port,
        user,
        host,
        password,
        database,
      });
      poolCluster = createPoolCluster();
      // the implementation actually accepts ConnectionConfig as well,
      // but the types do not reflect that
      poolCluster.add('name', {
        port,
        user,
        host,
        password,
        database,
      });
    });

    afterEach(done => {
      context.disable();
      memoryExporter.reset();
      instrumentation.setConfig({});
      instrumentation.disable();
      connection.end(() => {
        pool.end(() => {
          if (isPoolClusterEndIgnoreCallback()) {
            poolCluster.end();
            done();
          } else {
            // PoolCluster.end types in the package are invalid
            // https://github.com/sidorares/node-mysql2/pull/1332
            (poolCluster as any).end(() => {
              done();
            });
          }
        });
      });
    });

    describe('when the query is a string', () => {
      it('should name the span accordingly ', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          const query = connection.query(sql);

          query.on('end', () => {
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans[0].name, 'SELECT');
            assert.strictEqual(spans[0].attributes[ATTR_DB_QUERY_TEXT], sql);
            done();
          });
        });
      });
    });

    describe('when the query is an object', () => {
      it('should name the span accordingly ', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          const query = connection.query({ sql, values: [1] });

          query.on('end', () => {
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans[0].name, 'SELECT');
            assert.strictEqual(
              spans[0].attributes[ATTR_DB_QUERY_TEXT],
              query.sql
            );
            done();
          });
        });
      });
    });

    describe('#Connection.query', () => {
      it('should intercept connection.query(text: string)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          const query = connection.query<Result[]>(sql);
          let rows = 0;

          query.on('result', (row: RowDataPacket) => {
            assert.strictEqual(row.solution, 2);
            rows += 1;
          });

          query.on('end', () => {
            try {
              assert.strictEqual(rows, 1);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql);
            } catch (e) {
              done(e);
            }
            done();
          });
        });
      });

      it('should intercept connection.query(text: string, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          connection.query(sql, (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql);
            done();
          });
        });
      });

      it('should intercept connection.query(text: options, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          connection.query(
            { sql, values: [1] },
            (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].solution, 2);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql, [1]);
              done();
            }
          );
        });
      });

      it('should intercept connection.query(text: options, values: [], callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          connection.query({ sql }, [1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should intercept connection.query(text: string, values: [], callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT ? as solution';
          connection.query(sql, [1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 1);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should intercept connection.query(text: string, value: any, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT ? as solution';
          connection.query(sql, 1, (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 1);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should attach error messages to spans', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT ? as solution';
          connection.query(sql, (err, res) => {
            assert.ok(err);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, undefined, err!.message);
            done();
          });
        });
      });

      it('should not add comment by default', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          connection.query('SELECT 1+1 as solution', (e, r) => {
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            getLastQueries(1).then(([query]) => {
              try {
                assert.doesNotMatch(query, /.*traceparent.*/);
                done();
              } catch (e) {
                done(e);
              }
            });
          });
        });
      });

      it('should not add comment when specified if existing block comment', done => {
        instrumentation.setConfig({
          addSqlCommenterCommentToQueries: true,
        } as any);
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          connection.query('SELECT 1+1 as solution /*block comment*/', () => {
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            getLastQueries(1).then(([query]) => {
              assert.doesNotMatch(query, /.*traceparent.*/);
              done();
            });
          });
        });
      });

      it('should not add comment when specified if existing line comment', done => {
        instrumentation.setConfig({
          addSqlCommenterCommentToQueries: true,
        } as any);
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          connection.query('SELECT 1+1 as solution -- line comment', () => {
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            getLastQueries(1).then(([query]) => {
              assert.doesNotMatch(query, /.*traceparent.*/);
              done();
            });
          });
        });
      });

      it('should add comment when specified if no existing comment', done => {
        instrumentation.setConfig({
          addSqlCommenterCommentToQueries: true,
        } as any);
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          connection.query('SELECT 1+1 as solution', () => {
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            getLastQueries(1).then(([query]) => {
              assert.match(query, /.*traceparent.*/);
              done();
            });
          });
        });
      });
    });

    describe('#Connection.execute', () => {
      it('should intercept connection.execute(text: string)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          const query = connection.execute<Result[]>(sql);
          let rows = 0;

          query.on('result', (row: RowDataPacket) => {
            assert.strictEqual(row.solution, 2);
            rows += 1;
          });

          query.on('end', () => {
            assert.strictEqual(rows, 1);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql);
            done();
          });
        });
      });

      it('should intercept connection.execute(text: string, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          connection.execute(sql, (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql);
            done();
          });
        });
      });

      it('should intercept connection.execute(text: options, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          connection.execute(
            { sql, values: [1] },
            (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].solution, 2);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql, [1]);
              done();
            }
          );
        });
      });

      it('should intercept connection.execute(text: options, values: [], callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          connection.execute({ sql }, [1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should intercept connection.execute(text: string, values: [], callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          connection.execute(sql, [1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should intercept connection.execute(text: string, value: any, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          connection.execute(sql, [1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should attach error messages to spans', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT ? as solution';
          connection.execute(sql, (err, res) => {
            assert.ok(err);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, undefined, err!.message);
            done();
          });
        });
      });
    });

    describe('#Pool.query', () => {
      it('should intercept pool.query(text: string)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          const query = pool.query(sql);
          let rows = 0;

          query.on('result', (row: RowDataPacket) => {
            assert.strictEqual(row.solution, 2);
            rows += 1;
          });

          query.on('end', () => {
            assert.strictEqual(rows, 1);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql);
            done();
          });
        });
      });

      it('should intercept pool.getConnection().query(text: string)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          pool.getConnection((err, conn) => {
            const query = conn.query(sql);
            let rows = 0;

            query.on('result', (row: RowDataPacket) => {
              assert.strictEqual(row.solution, 2);
              rows += 1;
            });

            query.on('end', () => {
              assert.strictEqual(rows, 1);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql);
              done();
            });
          });
        });
      });

      it('should intercept pool.query(text: string, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          pool.query(sql, (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql);
            done();
          });
        });
      });

      it('should intercept pool.getConnection().query(text: string, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          pool.getConnection((err, conn) => {
            conn.query(sql, (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].solution, 2);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql);
              done();
            });
          });
        });
      });

      it('should intercept pool.query(text: options, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          pool.query({ sql, values: [1] }, (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should intercept pool.query(text: options, values: [], callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          pool.query({ sql }, [1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should intercept pool.query(text: string, values: [], callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT ? as solution';
          pool.query(sql, [1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 1);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should intercept pool.query(text: string, value: any, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT ? as solution';
          pool.query(sql, 1, (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 1);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should attach error messages to spans', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT ? as solution';
          pool.query(sql, (err, res) => {
            assert.ok(err);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, undefined, err!.message);
            done();
          });
        });
      });

      it('should not add comment by default', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          pool.query('SELECT 1+1 as solution', () => {
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            getLastQueries(1).then(([query]) => {
              assert.doesNotMatch(query, /.*traceparent.*/);
              done();
            });
          });
        });
      });

      it('should not add comment when specified if existing block comment', done => {
        instrumentation.setConfig({
          addSqlCommenterCommentToQueries: true,
        } as any);
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          pool.query('SELECT 1+1 as solution /*block comment*/', () => {
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            getLastQueries(1).then(([query]) => {
              assert.doesNotMatch(query, /.*traceparent.*/);
              done();
            });
          });
        });
      });

      it('should not add comment when specified if existing line comment', done => {
        instrumentation.setConfig({
          addSqlCommenterCommentToQueries: true,
        } as any);
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          pool.query('SELECT 1+1 as solution -- line comment', () => {
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            getLastQueries(1).then(([query]) => {
              assert.doesNotMatch(query, /.*traceparent.*/);
              done();
            });
          });
        });
      });

      it('should add comment when specified if no existing comment', done => {
        instrumentation.setConfig({
          addSqlCommenterCommentToQueries: true,
        } as any);
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          pool.query('SELECT 1+1 as solution', () => {
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            getLastQueries(1).then(([query]) => {
              assert.match(query, /.*traceparent.*/);
              done();
            });
          });
        });
      });
    });

    describe('#Pool.execute', () => {
      it('should intercept pool.execute(text: string)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          pool.execute(sql, (err, row: RowDataPacket[]) => {
            assert(!err);
            assert.strictEqual(row[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql);
            done();
          });
        });
      });

      it('should intercept pool.getConnection().execute(text: string)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          pool.getConnection((err, conn) => {
            const query = conn.execute(sql);
            let rows = 0;

            query.on('result', (row: RowDataPacket) => {
              assert.strictEqual(row.solution, 2);
              rows += 1;
            });

            query.on('end', () => {
              assert.strictEqual(rows, 1);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql);
              done();
            });
          });
        });
      });

      it('should intercept pool.execute(text: string, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          pool.execute(sql, (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql);
            done();
          });
        });
      });

      it('should intercept pool.getConnection().execute(text: string, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+1 as solution';
          pool.getConnection((err, conn) => {
            conn.execute(sql, (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].solution, 2);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql);
              done();
            });
          });
        });
      });

      it('should intercept pool.execute(text: options, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          pool.execute({ sql, values: [1] }, (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql);
            done();
          });
        });
      });

      it('should intercept pool.execute(text: options, values: [], callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          pool.execute({ sql }, [1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should intercept pool.execute(text: string, values: [], callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          pool.execute(sql, [1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should intercept pool.execute(text: string, value: any, callback)', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT 1+? as solution';
          pool.execute(sql, [1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, [1]);
            done();
          });
        });
      });

      it('should attach error messages to spans', done => {
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          const sql = 'SELECT ? as solution';
          pool.execute(sql, (err, res) => {
            assert.ok(err);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], sql, undefined, err!.message);
            done();
          });
        });
      });
    });

    describe('#PoolCluster', () => {
      it('should intercept poolClusterConnection.query(text: string)', done => {
        poolCluster.getConnection((err, poolClusterConnection) => {
          assert.ifError(err);
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT 1+1 as solution';
            const query = poolClusterConnection.query(sql);
            let rows = 0;

            query.on('result', (row: RowDataPacket) => {
              assert.strictEqual(row.solution, 2);
              rows += 1;
            });

            query.on('end', () => {
              assert.strictEqual(rows, 1);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql);
              done();
            });
          });
        });
      });

      it('should intercept poolClusterConnection.query(text: string, callback)', done => {
        poolCluster.getConnection((err, poolClusterConnection) => {
          assert.ifError(err);
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT 1+1 as solution';
            poolClusterConnection.query(sql, (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].solution, 2);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql);
              done();
            });
          });
        });
      });

      it('should intercept poolClusterConnection.query(text: options, callback)', done => {
        poolCluster.getConnection((err, poolClusterConnection) => {
          assert.ifError(err);
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT 1+? as solution';
            poolClusterConnection.query(
              { sql, values: [1] },
              (err, res: RowDataPacket[]) => {
                assert.ifError(err);
                assert.ok(res);
                assert.strictEqual(res[0].solution, 2);
                const spans = memoryExporter.getFinishedSpans();
                assert.strictEqual(spans.length, 1);
                assertSpan(spans[0], sql, [1]);
                done();
              }
            );
          });
        });
      });

      it('should intercept poolClusterConnection.query(text: options, values: [], callback)', done => {
        poolCluster.getConnection((err, poolClusterConnection) => {
          assert.ifError(err);
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT 1+? as solution';
            poolClusterConnection.query(
              { sql },
              [1],
              (err, res: RowDataPacket[]) => {
                assert.ifError(err);
                assert.ok(res);
                assert.strictEqual(res[0].solution, 2);
                const spans = memoryExporter.getFinishedSpans();
                assert.strictEqual(spans.length, 1);
                assertSpan(spans[0], sql, [1]);
                done();
              }
            );
          });
        });
      });

      it('should intercept poolClusterConnection.query(text: string, values: [], callback)', done => {
        poolCluster.getConnection((err, poolClusterConnection) => {
          assert.ifError(err);
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT ? as solution';
            poolClusterConnection.query(
              sql,
              [1],
              (err, res: RowDataPacket[]) => {
                assert.ifError(err);
                assert.ok(res);
                assert.strictEqual(res[0].solution, 1);
                const spans = memoryExporter.getFinishedSpans();
                assert.strictEqual(spans.length, 1);
                assertSpan(spans[0], sql, [1]);
                done();
              }
            );
          });
        });
      });

      it('should intercept poolClusterConnection.query(text: string, value: any, callback)', done => {
        poolCluster.getConnection((err, poolClusterConnection) => {
          assert.ifError(err);
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT ? as solution';
            poolClusterConnection.query(sql, 1, (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].solution, 1);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql, [1]);
              done();
            });
          });
        });
      });

      it('should attach error messages to spans', done => {
        poolCluster.getConnection((err, poolClusterConnection) => {
          assert.ifError(err);
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT ? as solution';
            poolClusterConnection.query(sql, (err, res) => {
              assert.ok(err);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql, undefined, err!.message);
              done();
            });
          });
        });
      });

      it('should get connection by name', done => {
        poolCluster.getConnection('name', (err, poolClusterConnection) => {
          assert.ifError(err);
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT 1 as solution';
            poolClusterConnection.query(sql, (err, res) => {
              assert.ifError(err);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql);
              done();
            });
          });
        });
      });

      it('should get connection by name and selector', done => {
        poolCluster.getConnection(
          'name',
          'ORDER',
          (err, poolClusterConnection) => {
            assert.ifError(err);
            const sql = 'SELECT 1 as solution';
            poolClusterConnection.query(sql, (err, res) => {
              assert.ifError(err);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql);
              done();
            });
          }
        );
      });
    });

    describe('#responseHook', () => {
      const queryResultAttribute = 'query_result';

      describe('invalid response hook', () => {
        beforeEach(() => {
          const config: MySQL2InstrumentationConfig = {
            responseHook: (span, responseHookInfo) => {
              throw new Error('random failure!');
            },
          };
          instrumentation.setConfig(config);
        });

        it('should not affect the behavior of the query', done => {
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT 1+1 as solution';
            connection.query(sql, (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].solution, 2);
              done();
            });
          });
        });
      });

      describe('valid response hook', () => {
        beforeEach(() => {
          const config: MySQL2InstrumentationConfig = {
            responseHook: (span, responseHookInfo) => {
              span.setAttribute(
                queryResultAttribute,
                JSON.stringify(responseHookInfo.queryResults)
              );
            },
          };
          instrumentation.setConfig(config);
        });

        it('should extract data from responseHook - connection', done => {
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT 1+1 as solution';
            connection.query(sql, (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].solution, 2);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], sql);
              assert.strictEqual(
                spans[0].attributes[queryResultAttribute],
                JSON.stringify(res)
              );
              done();
            });
          });
        });

        it('should extract data from responseHook - pool', done => {
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            const sql = 'SELECT 1+1 as solution';
            pool.getConnection((err, conn) => {
              conn.query(sql, (err, res: RowDataPacket[]) => {
                assert.ifError(err);
                assert.ok(res);
                assert.strictEqual(res[0].solution, 2);
                const spans = memoryExporter.getFinishedSpans();
                assert.strictEqual(spans.length, 1);
                assertSpan(spans[0], sql);
                assert.strictEqual(
                  spans[0].attributes[queryResultAttribute],
                  JSON.stringify(res)
                );
                done();
              });
            });
          });
        });

        it('should extract data from responseHook - poolCluster', done => {
          poolCluster.getConnection((err, poolClusterConnection) => {
            assert.ifError(err);
            const span = provider.getTracer('default').startSpan('test span');
            context.with(trace.setSpan(context.active(), span), () => {
              const sql = 'SELECT 1+1 as solution';
              poolClusterConnection.query(sql, (err, res: RowDataPacket[]) => {
                assert.ifError(err);
                assert.ok(res);
                assert.strictEqual(res[0].solution, 2);
                const spans = memoryExporter.getFinishedSpans();
                assert.strictEqual(spans.length, 1);
                assertSpan(spans[0], sql);
                assert.strictEqual(
                  spans[0].attributes[queryResultAttribute],
                  JSON.stringify(res)
                );
                done();
              });
            });
          });
        });
      });
    });
    describe('#maskStatementHook', () => {
      beforeEach(done => {
        //create table user and insert data
        rootConnection.query(
          'CREATE TABLE user (id INT, name VARCHAR(255), age INT)',
          () => {
            rootConnection.query(
              'INSERT INTO user (id, name, age) VALUES (1, "test", 35)',
              done
            );
          }
        );
      });

      afterEach(done => {
        rootConnection.query('DROP TABLE user', done);
      });
      describe('default maskStatementHook', () => {
        beforeEach(done => {
          instrumentation.setConfig({
            maskStatement: true,
          });
          memoryExporter.reset();
          done();
        });

        it('should mask string and numbers in statements', done => {
          const query =
            "SELECT * FROM user WHERE name = 'test' AND age = 35 AND id = 1";
          const maskedQuery =
            'SELECT * FROM user WHERE name = ? AND age = ? AND id = ?';
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            connection.query(query, (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].name, 'test');
              assert.strictEqual(res[0].age, 35);
              assert.strictEqual(res[0].id, 1);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], maskedQuery);
              done();
            });
          });
        });
      });
      describe('custom maskStatementHook', () => {
        beforeEach(done => {
          instrumentation.setConfig({
            maskStatement: true,
            maskStatementHook: query => {
              return query
                .replace(/\b\d+\b/g, '*')
                .replace(/(["'])(?:(?=(\\?))\2.)*?\1/g, '*');
            },
          });
          memoryExporter.reset();
          done();
        });

        it('should mask string and numbers in statements', done => {
          const query =
            "SELECT * FROM user WHERE name = 'test' AND age = 35 AND id = 1";
          const maskedQuery =
            'SELECT * FROM user WHERE name = * AND age = * AND id = *';
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            connection.query(query, (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].name, 'test');
              assert.strictEqual(res[0].age, 35);
              assert.strictEqual(res[0].id, 1);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], maskedQuery);
              done();
            });
          });
        });
      });
      describe('maskStatementHook with error', () => {
        beforeEach(done => {
          instrumentation.setConfig({
            maskStatement: true,
            maskStatementHook: () => {
              throw new Error('random failure!');
            },
          });
          memoryExporter.reset();
          done();
        });
        it('should not affect the behavior of the query', done => {
          const query =
            "SELECT * FROM user WHERE name = 'test' AND age = 35 AND id = 1";
          const errorQuery =
            'Could not determine the query due to an error in masking or formatting';
          const span = provider.getTracer('default').startSpan('test span');
          context.with(trace.setSpan(context.active(), span), () => {
            connection.query(query, (err, res: RowDataPacket[]) => {
              assert.ifError(err);
              assert.ok(res);
              assert.strictEqual(res[0].name, 'test');
              assert.strictEqual(res[0].age, 35);
              assert.strictEqual(res[0].id, 1);
              const spans = memoryExporter.getFinishedSpans();
              assert.strictEqual(spans.length, 1);
              assertSpan(spans[0], errorQuery);
              done();
            });
          });
        });
      });
    });
    describe('#maskStatement', () => {
      beforeEach(done => {
        memoryExporter.reset();
        done();
      });

      it('should mask query if maskStatement is true', done => {
        instrumentation.setConfig({
          maskStatement: true,
        });
        const query = 'SELECT 1+1 as solution';
        const maskedQuery = 'SELECT ?+? as solution';
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          connection.query(query, (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], maskedQuery);
            done();
          });
        });
      });
      it('should return masked query, if values are present', done => {
        instrumentation.setConfig({
          maskStatement: true,
        });
        const query = 'SELECT ?+? as solution';
        const maskedQuery = 'SELECT ?+? as solution';
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          connection.query(query, [1, 1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], maskedQuery);
            done();
          });
        });
      });
      it('should not mask query if maskStatement is false (default)', done => {
        const query = 'SELECT 1+1 as solution';
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          connection.query(query, (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], query);
            done();
          });
        });
      });
      it('should return query with values, if values are present and maskStatement is false', done => {
        instrumentation.setConfig({
          maskStatement: false,
        });
        const query = 'SELECT ?+? as solution';
        const queryWithValues = 'SELECT 1+1 as solution';
        const span = provider.getTracer('default').startSpan('test span');
        context.with(trace.setSpan(context.active(), span), () => {
          connection.query(query, [1, 1], (err, res: RowDataPacket[]) => {
            assert.ifError(err);
            assert.ok(res);
            assert.strictEqual(res[0].solution, 2);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans.length, 1);
            assertSpan(spans[0], queryWithValues);
            done();
          });
        });
      });
    });
  });
  describe('promise API', () => {
    let instrumentation: MySQL2Instrumentation;

    let contextManager: AsyncLocalStorageContextManager;
    const memoryExporter = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
    });
    let connection: ConnectionAsync;
    let rootConnection: ConnectionAsync;
    let createConnection: typeof createConnectionAsync;

    before(async function () {
      // cleanup cache for 'mysql2'
      // in previous iterations these tests would have passed since 'mysql2' was already loaded,
      // but 'mysql2/promise' does not import 'mysql2'. Therefore, if used without ever loading 'mysql2',
      // the relevant code would never get patched.
      delete require.cache[require.resolve('../src')];
      Object.keys(require.cache).forEach(key => {
        if (key.includes('mysql2/')) {
          delete require.cache[key];
        }
      });

      // Here we want to dynamically load the instrumentation.
      // - `await import('../src')` does not work with tsconfig `moduleResolution: "node16"`
      //   because relative imports must use a suffix
      // - `await import('../src/index.js')` does not work because when running
      //   the test files from "./test/", instead of from "./build/test/", there
      //   *isn't* a "index.js" file at that relative path.
      // - `await import('../dist/index.mjs')` does not work because that
      //   is a different module, hence mismatched `MySQL2Instrumentation` types.
      // We fallback to using `require`. This is what the emitted JS used when
      // tsconfig was target=ES2017,module=commonjs. It also matches the
      // `require.cache` deletions above.
      //
      // (IMO, a better solution for a clean test of `mysql2/promise` would
      // be to use out-of-process testing as provided by `runTestFixture` in
      // contrib-test-utils.)
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { MySQL2Instrumentation } = require('../src');
      instrumentation = new MySQL2Instrumentation();
      instrumentation.enable();
      instrumentation.disable();

      // createConnection = (await import('mysql2/promise')).createConnection;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      createConnection = require('mysql2/promise').createConnection;

      if (!shouldTest) {
        // this.skip() workaround
        // https://github.com/mochajs/mocha/issues/2683#issuecomment-375629901
        this.test!.parent!.pending = true;
        this.skip();
      }
      rootConnection = await createConnection({
        port,
        user: 'root',
        host,
        password: rootPassword,
        database,
      });
    });

    after(async function () {
      await rootConnection.end();
    });

    beforeEach(async () => {
      instrumentation.disable();
      contextManager = new AsyncLocalStorageContextManager().enable();
      context.setGlobalContextManager(contextManager);
      instrumentation.setTracerProvider(provider);
      instrumentation.enable();
      connection = await createConnection({
        port,
        user,
        host,
        password,
        database,
      });
    });

    afterEach(async () => {
      context.disable();
      memoryExporter.reset();
      instrumentation.setConfig({});
      instrumentation.disable();
      await connection.end();
    });

    it('should attach error messages to spans', async () => {
      const span = provider.getTracer('default').startSpan('test span');
      await context.with(trace.setSpan(context.active(), span), async () => {
        const sql = 'SELECT ? as solution';
        let err: Error;
        await assert.rejects(async () => {
          try {
            await connection.execute(sql);
          } catch (e) {
            err = e instanceof Error ? e : new Error(e as string);
            throw e;
          }
        });
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1);
        assertSpan(spans[0], sql, undefined, err!.message);
      });
    });

    describe('#Connection.query', () => {
      it('should intercept connection.query(text: string)', async () => {
        const span = provider.getTracer('default').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          const sql = 'SELECT 1+1 as solution';
          const result = await connection.query<Result[]>(sql);
          const rows = result[0];
          assert.strictEqual(rows.length, 1);
          assert.strictEqual(rows[0].solution, 2);
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, 1);
          assertSpan(spans[0], sql);
        });
      });
    });

    describe('#Connection.execute', () => {
      it('should intercept connection.execute(text: string, phs: [])', async () => {
        const span = provider.getTracer('default').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          const sql = 'SELECT 1+? as solution';
          const result = await connection.execute<Result[]>(sql, [1]);
          const rows = result[0];
          assert.strictEqual(rows.length, 1);
          assert.strictEqual(rows[0].solution, 2);
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, 1);
          assertSpan(spans[0], sql, [1]);
        });
      });
    });
  });
});

function assertSpan(
  span: ReadableSpan,
  sql: string,
  values?: any,
  errorMessage?: string
) {
  assert.strictEqual(
    span.attributes[ATTR_DB_SYSTEM_NAME],
    DB_SYSTEM_NAME_VALUE_MYSQL
  );
  assert.strictEqual(span.attributes[ATTR_DB_NAMESPACE], database);
  assert.strictEqual(span.attributes[ATTR_DB_QUERY_TEXT], format(sql, values));
  assert.strictEqual(span.attributes[ATTR_SERVER_ADDRESS], host);
  assert.strictEqual(span.attributes[ATTR_SERVER_PORT], port);

  if (errorMessage) {
    assert.strictEqual(span.status.message, errorMessage);
    assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
  }
}

function isPoolClusterEndIgnoreCallback() {
  // Since v2.2.0 `end` function respect callback
  // https://github.com/sidorares/node-mysql2/commit/1481015626e506754adc4308e5508356a3a03aa0
  return semver.lt(LIB_VERSION, '2.2.0');
}

function createDuplexPair(): [Duplex, Duplex] {
  const aToB = new PassThrough();
  const bToA = new PassThrough();

  const makeSide = (readable: PassThrough, writable: PassThrough): Duplex => {
    const duplex = new Duplex({
      write(chunk, encoding, callback) {
        if (!writable.write(chunk, encoding)) {
          writable.once('drain', callback);
        } else {
          callback();
        }
      },
      final(callback) {
        writable.end(callback);
      },
      read() {},
    });

    readable.on('data', chunk => {
      if (!duplex.push(chunk)) {
        readable.pause();
      }
    });
    readable.on('end', () => {
      duplex.push(null);
    });
    return duplex;
  };

  return [makeSide(bToA, aToB), makeSide(aToB, bToA)];
}

interface MockServerConnection {
  sequenceId: number;
  serverHandshake: (args: Record<string, unknown>) => void;
  writeColumns: (columns: Record<string, unknown>[]) => void;
  writeTextRow: (row: unknown[]) => void;
  writeEof: () => void;
  writeOk: (args?: Record<string, unknown>) => void;
  writeError: (args: Record<string, unknown>) => void;
  on: (event: string, listener: (...args: unknown[]) => void) => void;
}

function createMockServerStream(
  onQuery: (sql: string, serverConnection: MockServerConnection) => void
): Duplex {
  const [clientStream, serverStream] = createDuplexPair();
  const mysql2Internals = mysql2Lib as unknown as {
    Connection: new (opts: { config: unknown }) => MockServerConnection;
    ConnectionConfig: new (opts: Record<string, unknown>) => unknown;
  };

  const serverConfig = new mysql2Internals.ConnectionConfig({
    stream: serverStream,
    isServer: true,
  });
  const serverConnection = new mysql2Internals.Connection({
    config: serverConfig,
  });
  serverConnection.on('query', packet => {
    serverConnection.sequenceId = 1;
    onQuery(String(packet), serverConnection);
  });
  serverConnection.on('stmt_prepare', () => {
    serverConnection.sequenceId = 1;
    serverConnection.writeError({
      code: 1105,
      message: 'Mock prepare',
    });
  });
  serverConnection.serverHandshake({
    protocolVersion: 10,
    serverVersion: '8.0.36',
    connectionId: 1,
    statusFlags: 2,
    characterSet: 33,
    capabilityFlags: 0xffffff,
  });

  return clientStream;
}

const mockIdColumn = {
  catalog: 'def',
  schema: 'test_db',
  table: 't',
  orgTable: 't',
  name: 'id',
  orgName: 'id',
  characterSet: 33,
  columnLength: 11,
  columnType: 3,
  flags: 0,
  decimals: 0,
};

describe('event-emitter and streaming queries without callbacks', () => {
  const memoryExporter = new InMemorySpanExporter();
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
  });
  let contextManager: AsyncLocalStorageContextManager;

  beforeEach(() => {
    instrumentation.disable();
    memoryExporter.reset();
    contextManager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(contextManager);
    instrumentation.setTracerProvider(provider);
    instrumentation.enable();
  });

  afterEach(() => {
    instrumentation.disable();
    contextManager.disable();
    context.disable();
  });

  it('ends span on end (not first result) for connection.query(sql, values)', done => {
    const clientStream = createMockServerStream((_sql, srv) => {
      srv.writeColumns([mockIdColumn]);
      srv.writeTextRow(['1']);
      srv.writeTextRow(['2']);
      srv.writeEof();
    });
    const connection = createConnection({ stream: () => clientStream });

    connection.connect(connectErr => {
      assert.ifError(connectErr);
      const seenRows: number[] = [];
      const query = connection.query('SELECT id FROM t WHERE id >= ?', [1]);
      query.on('result', (row: { id: number }) => {
        seenRows.push(row.id);
        assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);
      });
      query.on('error', done);
      query.on('end', () => {
        assert.deepStrictEqual(seenRows, [1, 2]);
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1);
        assert.strictEqual(
          spans[0].attributes[ATTR_DB_QUERY_TEXT],
          'SELECT id FROM t WHERE id >= 1'
        );
        connection.end(() => done());
      });
    });
  });

  it('ends span for 1-arg connection.query returning 0 rows', done => {
    const clientStream = createMockServerStream((_sql, srv) => {
      srv.writeColumns([mockIdColumn]);
      srv.writeEof();
    });
    const connection = createConnection({ stream: () => clientStream });

    connection.connect(connectErr => {
      assert.ifError(connectErr);
      let resultCount = 0;
      const query = connection.query('SELECT id FROM t WHERE 1 = 0');
      query.on('result', () => {
        resultCount++;
      });
      query.on('error', done);
      query.on('end', () => {
        assert.strictEqual(resultCount, 0);
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1);
        assert.strictEqual(
          spans[0].attributes[ATTR_DB_QUERY_TEXT],
          'SELECT id FROM t WHERE 1 = 0'
        );
        connection.end(() => done());
      });
    });
  });

  it('ends span on end for connection.query(options, values).stream()', done => {
    const clientStream = createMockServerStream((_sql, srv) => {
      srv.writeColumns([mockIdColumn]);
      srv.writeTextRow(['10']);
      srv.writeTextRow(['20']);
      srv.writeEof();
    });
    const connection = createConnection({ stream: () => clientStream });

    connection.connect(connectErr => {
      assert.ifError(connectErr);
      const streamed: number[] = [];
      const stream = connection
        .query({ sql: 'SELECT id FROM t WHERE id > ?' }, [5])
        .stream();
      stream.on('data', (row: { id: number }) => {
        streamed.push(row.id);
      });
      stream.on('error', done);
      stream.on('end', () => {
        assert.deepStrictEqual(streamed, [10, 20]);
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1);
        assert.strictEqual(
          spans[0].attributes[ATTR_DB_QUERY_TEXT],
          'SELECT id FROM t WHERE id > 5'
        );
        connection.end(() => done());
      });
    });
  });

  it('ends span with ERROR status when 2-arg query without callback emits error', done => {
    const clientStream = createMockServerStream((_sql, srv) => {
      srv.writeError({ code: 1054, message: "Unknown column 'bad'" });
    });
    const connection = createConnection({ stream: () => clientStream });

    connection.connect(connectErr => {
      assert.ifError(connectErr);
      let queryErr: Error | undefined;
      const query = connection.query('SELECT bad FROM t WHERE id = ?', [1]);
      query.on('error', err => {
        queryErr = err;
      });
      query.on('end', () => {
        assert.ok(queryErr);
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1);
        assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
        assert.ok(spans[0].status.message?.includes("Unknown column 'bad'"));
        connection.end(() => done());
      });
    });
  });

  it('ends span for 3-arg query with undefined callback and 2-arg execute without callback', done => {
    const clientStream = createMockServerStream((_sql, srv) => {
      srv.writeOk({ affectedRows: 1 });
    });
    const connection = createConnection({ stream: () => clientStream });

    connection.connect(connectErr => {
      assert.ifError(connectErr);
      const query = connection.query(
        'DELETE FROM t WHERE id = ?',
        [1],
        undefined
      );
      query.on('error', done);
      query.on('end', () => {
        const execCmd = connection.execute('SELECT ? FROM t', [1]);
        execCmd.on('error', err => {
          assert.ok(err.message.includes('Mock prepare'));
        });
        execCmd.once('end', () => {
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, 2);
          assert.strictEqual(spans[0].status.code, SpanStatusCode.UNSET);
          assert.strictEqual(spans[1].status.code, SpanStatusCode.ERROR);
          connection.end(() => done());
        });
      });
    });
  });
});

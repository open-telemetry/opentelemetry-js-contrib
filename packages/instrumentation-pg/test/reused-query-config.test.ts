/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { context, trace, TraceFlags } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import * as testUtils from '@opentelemetry/contrib-test-utils';
import { DataPoint, Histogram } from '@opentelemetry/sdk-metrics';
import {
  ATTR_ERROR_TYPE,
  METRIC_DB_CLIENT_OPERATION_DURATION,
} from '@opentelemetry/semantic-conventions';
import * as assert from 'assert';
import type * as pg from 'pg';
import type * as pgPool from 'pg-pool';
import { setFlagsFromString } from 'v8';
import { runInNewContext } from 'vm';
import { PgInstrumentation } from '../src';

const CONFIG = {
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
  database: process.env.POSTGRES_DB || 'postgres',
  host: process.env.POSTGRES_HOST || 'localhost',
  port: process.env.POSTGRES_PORT
    ? parseInt(process.env.POSTGRES_PORT, 10)
    : 15432,
};

// Skips these tests if false (default)
const describeWithPostgres = process.env.RUN_POSTGRES_TESTS
  ? describe
  : describe.skip;

describeWithPostgres('reused query config', () => {
  let instrumentation: PgInstrumentation;
  let pool: pgPool<pg.Client>;

  function createPool(): pgPool<pg.Client> {
    const Pool = require('pg-pool');
    return new Pool({ ...CONFIG, max: 2 });
  }

  before(() => {
    instrumentation = new PgInstrumentation();
    pool = createPool();
  });

  after(async () => {
    await pool.end();
    instrumentation.disable();
  });

  describe('memory', () => {
    const QUERIES = 50;
    // The last call or two may still be referenced by the pool or the config.
    const MAX_RETAINED = 5;

    async function countRetainedCallbacks(text: string, expected?: string) {
      const config = { text };
      const callbacks: WeakRef<object>[] = [];
      for (let i = 0; i < QUERIES; i++) {
        await new Promise<void>((resolve, reject) => {
          const callback = (err: unknown) =>
            (err as { code?: string } | null)?.code === expected
              ? resolve()
              : reject(err);
          callbacks.push(new WeakRef(callback));
          // @types/pg has no (config, values, callback) overload.
          (pool as any).query(config, [i], callback);
        });
      }

      await new Promise(resolve => setImmediate(resolve));
      setFlagsFromString('--expose-gc');
      runInNewContext('gc')();
      return callbacks.filter(ref => ref.deref() !== undefined).length;
    }

    it('should not retain the callbacks of earlier queries', async () => {
      const retained = await countRetainedCallbacks('SELECT $1::int AS value');
      assert.ok(
        retained <= MAX_RETAINED,
        `${retained} of ${QUERIES} callbacks are still reachable`
      );
    });

    it('should not retain the callbacks of earlier failed queries', async () => {
      const retained = await countRetainedCallbacks(
        'SELECT $1::int FROM nonexistent_table',
        '42P01'
      );
      assert.ok(
        retained <= MAX_RETAINED,
        `${retained} of ${QUERIES} callbacks are still reachable`
      );
    });
  });

  describe('callback and duration metric', () => {
    const QUERIES = 5;
    let postgres: typeof pg;
    let client: pg.Client;
    let metricReader: testUtils.TestMetricReader;

    before(async () => {
      postgres = require('pg');
      client = new postgres.Client(CONFIG);
      await client.connect();
    });

    after(async () => {
      await client.end();
    });

    beforeEach(() => {
      instrumentation.setConfig({});
      metricReader = testUtils.initMeterProvider(instrumentation);
    });

    afterEach(() => {
      context.disable();
    });

    async function getDurations() {
      const { resourceMetrics, errors } = await metricReader.collect();
      assert.deepStrictEqual(errors, []);
      const metric = resourceMetrics.scopeMetrics
        .flatMap(scope => scope.metrics)
        .find(
          metric =>
            metric.descriptor.name === METRIC_DB_CLIENT_OPERATION_DURATION
        );
      assert.ok(metric, 'expected query duration metric');
      return (metric.dataPoints as DataPoint<Histogram>[]).map(point => ({
        errorType: point.attributes[ATTR_ERROR_TYPE],
        count: point.value.count,
      }));
    }

    // Runs `config` with a callback of its own and collects what it is called with.
    async function runWithOwnCallback(config: pg.QueryConfig, times: number) {
      const calls: { err: unknown; rows?: unknown[] }[] = [];
      let onCall: () => void;
      const callback = (err: unknown, res?: pg.QueryResult) => {
        calls.push({ err, rows: res?.rows });
        onCall();
      };
      const ownConfig = Object.assign(config, { callback });
      for (let i = 0; i < times; i++) {
        await new Promise<void>(resolve => {
          onCall = resolve;
          assert.strictEqual(client.query(ownConfig), undefined);
        });
      }
      return calls;
    }

    function withParentSpan<T>(fn: () => T): T {
      context.setGlobalContextManager(
        new AsyncLocalStorageContextManager().enable()
      );
      const parent = trace.wrapSpanContext({
        traceId: 'd4cda95b652f4a1592b449d5929fda1b',
        spanId: '6e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      });
      return context.with(trace.setSpan(context.active(), parent), fn);
    }

    it('should record each query once', async () => {
      const calls = await runWithOwnCallback(
        { name: 'own', text: 'SELECT $1::int AS value', values: [7] },
        QUERIES
      );

      assert.deepStrictEqual(
        calls,
        Array(QUERIES).fill({ err: null, rows: [{ value: 7 }] })
      );
      assert.deepStrictEqual(await getDurations(), [
        { errorType: undefined, count: QUERIES },
      ]);
    });

    it('should leave the callback of the caller on the config', async () => {
      await new Promise<void>((resolve, reject) => {
        const callback = (err: Error) => (err ? reject(err) : resolve());
        const config = { text: 'SELECT 1', callback };
        client.query(config);
        assert.strictEqual(config.callback, callback);
      });
    });

    it('should record each failed query once', async () => {
      const calls = await runWithOwnCallback(
        { text: 'SELECT foo FROM nonexistent_table' },
        QUERIES
      );

      assert.deepStrictEqual(
        calls.map(({ err }) => (err as { code?: string }).code),
        Array(QUERIES).fill('42P01')
      );
      assert.deepStrictEqual(await getDurations(), [
        { errorType: '42P01', count: QUERIES },
      ]);
    });

    it('should record each query once inside a parent span', async () => {
      await withParentSpan(() =>
        runWithOwnCallback({ text: 'SELECT 1' }, QUERIES)
      );

      assert.deepStrictEqual(await getDurations(), [
        { errorType: undefined, count: QUERIES },
      ]);
    });

    it('should still add the sqlcommenter comment', async () => {
      instrumentation.setConfig({ addSqlCommenterCommentToQueries: true });
      const text = 'SELECT current_query() AS text';
      const config = { text };
      const calls = await withParentSpan(() => runWithOwnCallback(config, 2));

      for (const { rows } of calls) {
        const sent = (rows as { text: string }[])[0].text;
        assert.match(sent, /traceparent='00-d4cda95b652f4a1592b449d5929fda1b-/);
      }
      assert.strictEqual(config.text, text);
      assert.deepStrictEqual(await getDurations(), [
        { errorType: undefined, count: 2 },
      ]);
    });

    it('should not record twice when pg left a callback on the config', async () => {
      // pg before 8.23.1 writes a call's callback on its config, later ones copy it.
      const probe = { text: 'SELECT 1' };
      new postgres.Query(probe, () => {});
      const pgKeepsCallback = 'callback' in probe;

      const config = { text: 'SELECT 1' };
      let calls = 0;
      await new Promise<unknown>((resolve, reject) => {
        const callback = (err: Error) => {
          calls++;
          if (err) {
            reject(err);
          } else if (calls === (pgKeepsCallback ? 2 : 1)) {
            resolve(result);
          }
        };
        // @types/pg has no (config, values, callback) overload.
        (client as any).query(config, [], callback);
        // Reruns the stored callback, or returns a promise where pg stored none.
        const result: unknown = client.query(config);
        assert.strictEqual(result === undefined, pgKeepsCallback);
      });

      assert.deepStrictEqual(await getDurations(), [
        { errorType: undefined, count: 2 },
      ]);
    });

    it('should keep the patched callback on a Query instance', async () => {
      const rows = await new Promise((resolve, reject) => {
        const query = new postgres.Query('SELECT 1 AS value', []);
        Object.assign(query, {
          callback: (err: Error | null, res: pg.QueryResult) =>
            err ? reject(err) : resolve(res.rows),
        });
        client.query(query);
      });

      assert.deepStrictEqual(rows, [{ value: 1 }]);
      assert.deepStrictEqual(await getDurations(), [
        { errorType: undefined, count: 1 },
      ]);
    });

    it('should record each query once for two pools sharing a config', async () => {
      const otherPool = createPool();
      try {
        const config = { name: 'shared', text: 'SELECT $1::int AS value' };
        const results = await Promise.all(
          Array.from({ length: 20 }, (_, i) =>
            (i % 2 ? pool : otherPool).query(config, [i])
          )
        );

        assert.deepStrictEqual(
          results.map(result => result.rows[0].value),
          Array.from({ length: 20 }, (_, i) => i)
        );
        assert.deepStrictEqual(await getDurations(), [
          { errorType: undefined, count: 20 },
        ]);
      } finally {
        await otherPool.end();
      }
    });
  });
});

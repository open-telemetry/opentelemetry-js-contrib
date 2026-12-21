/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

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
});

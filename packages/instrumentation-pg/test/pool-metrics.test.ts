/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as testUtils from '@opentelemetry/contrib-test-utils';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as assert from 'assert';
import { EventEmitter } from 'events';
import * as sinon from 'sinon';
import { PgInstrumentation } from '../src';
import { PgPoolExtended, PgPoolOptionsParams } from '../src/internal-types';
import {
  ATTR_DB_CLIENT_CONNECTION_POOL_NAME,
  METRIC_DB_CLIENT_CONNECTION_COUNT,
  METRIC_DB_CLIENT_CONNECTION_MAX,
  METRIC_DB_CLIENT_CONNECTION_PENDING_REQUESTS,
} from '../src/semconv';

function createMockPool(options: Partial<PgPoolOptionsParams>): PgPoolExtended {
  const pool = new EventEmitter() as unknown as PgPoolExtended;
  pool.options = {
    max: 10,
    ...options,
  } as PgPoolOptionsParams;
  Object.defineProperty(pool, 'totalCount', { value: 1, writable: true });
  Object.defineProperty(pool, 'idleCount', { value: 0, writable: true });
  Object.defineProperty(pool, 'waitingCount', { value: 0, writable: true });
  pool.ending = false;
  return pool;
}

// Exercise pool metric attributes without requiring a PostgreSQL server.
describe('pg pool connectionString metrics', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  let instrumentation: PgInstrumentation;
  let metricReader: testUtils.TestMetricReader;

  beforeEach(() => {
    instrumentation = new PgInstrumentation({ enabled: false });
    instrumentation.setTracerProvider(provider);
    metricReader = testUtils.initMeterProvider(instrumentation);
    exporter.reset();
  });

  it('produces distinct db.client.connection.pool.name attributes for multiple pools with different connectionStrings', async () => {
    const poolA = createMockPool({
      connectionString:
        'postgresql://user_a:secret_a@db-a.example.com:5432/orders_db',
      max: 4,
    });
    const poolB = createMockPool({
      connectionString:
        'postgresql://user_b:secret_b@db-b.example.com:6543/users_db',
      max: 8,
    });

    const originalConnect = sinon.stub().callsFake(function (
      this: PgPoolExtended
    ) {
      this.emit('connect');
      return Promise.resolve({});
    });
    const patchedConnect =
      instrumentation['_getPoolConnectPatch']()(originalConnect);

    await patchedConnect.call(poolA);
    await patchedConnect.call(poolB);

    const { resourceMetrics, errors } = await metricReader.collect();
    assert.deepStrictEqual(errors, []);

    const metrics = resourceMetrics.scopeMetrics.flatMap(
      scope => scope.metrics
    );

    const maxMetric = metrics.find(
      m => m.descriptor.name === METRIC_DB_CLIENT_CONNECTION_MAX
    );
    assert.ok(maxMetric, `expected ${METRIC_DB_CLIENT_CONNECTION_MAX} metric`);
    const maxByPool = new Map(
      maxMetric.dataPoints.map(dp => [
        dp.attributes[ATTR_DB_CLIENT_CONNECTION_POOL_NAME],
        dp.value,
      ])
    );
    assert.strictEqual(maxByPool.get('db-a.example.com:5432/orders_db'), 4);
    assert.strictEqual(maxByPool.get('db-b.example.com:6543/users_db'), 8);

    const countMetric = metrics.find(
      m => m.descriptor.name === METRIC_DB_CLIENT_CONNECTION_COUNT
    );
    assert.ok(
      countMetric,
      `expected ${METRIC_DB_CLIENT_CONNECTION_COUNT} metric`
    );
    const countPoolNames = new Set(
      countMetric.dataPoints.map(
        dp => dp.attributes[ATTR_DB_CLIENT_CONNECTION_POOL_NAME]
      )
    );
    assert.ok(countPoolNames.has('db-a.example.com:5432/orders_db'));
    assert.ok(countPoolNames.has('db-b.example.com:6543/users_db'));

    const pendingMetric = metrics.find(
      m => m.descriptor.name === METRIC_DB_CLIENT_CONNECTION_PENDING_REQUESTS
    );
    assert.ok(
      pendingMetric,
      `expected ${METRIC_DB_CLIENT_CONNECTION_PENDING_REQUESTS} metric`
    );
    const pendingPoolNames = new Set(
      pendingMetric.dataPoints.map(
        dp => dp.attributes[ATTR_DB_CLIENT_CONNECTION_POOL_NAME]
      )
    );
    assert.ok(pendingPoolNames.has('db-a.example.com:5432/orders_db'));
    assert.ok(pendingPoolNames.has('db-b.example.com:6543/users_db'));

    // Ensure credentials are never leaked into any pool name attribute.
    for (const metric of [maxMetric, countMetric, pendingMetric]) {
      for (const dp of metric.dataPoints) {
        const poolName = String(
          dp.attributes[ATTR_DB_CLIENT_CONNECTION_POOL_NAME]
        );
        assert.ok(!poolName.includes('user_a'));
        assert.ok(!poolName.includes('secret_a'));
        assert.ok(!poolName.includes('user_b'));
        assert.ok(!poolName.includes('secret_b'));
      }
    }
  });

  it('prefers connectionString over host/port/database and falls back on malformed connectionString', async () => {
    const poolOverride = createMockPool({
      connectionString: 'postgresql://db.example.com:6543/users_db',
      host: 'ignored-host',
      port: 5432,
      database: 'ignored_db',
      max: 6,
    });
    const poolMalformed = createMockPool({
      connectionString: 'not-a-valid-url',
      max: 3,
    });

    const originalConnect = sinon.stub().resolves({});
    const patchedConnect =
      instrumentation['_getPoolConnectPatch']()(originalConnect);

    await patchedConnect.call(poolOverride);
    await patchedConnect.call(poolMalformed);

    const { resourceMetrics, errors } = await metricReader.collect();
    assert.deepStrictEqual(errors, []);

    const maxMetric = resourceMetrics.scopeMetrics
      .flatMap(scope => scope.metrics)
      .find(m => m.descriptor.name === METRIC_DB_CLIENT_CONNECTION_MAX);
    assert.ok(maxMetric, `expected ${METRIC_DB_CLIENT_CONNECTION_MAX} metric`);

    const maxByPool = new Map(
      maxMetric.dataPoints.map(dp => [
        dp.attributes[ATTR_DB_CLIENT_CONNECTION_POOL_NAME],
        dp.value,
      ])
    );
    assert.strictEqual(maxByPool.get('db.example.com:6543/users_db'), 6);
    assert.strictEqual(
      maxByPool.get('unknown_host:unknown_port/unknown_database'),
      3
    );
  });
});

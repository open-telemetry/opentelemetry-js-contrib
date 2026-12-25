/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { InstrumentationConfig } from '@opentelemetry/instrumentation';
import {
  TracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace';
import * as assert from 'assert';
import * as pg from 'pg';
import { PgInstrumentationConfig } from '../src';
import { AttributeNames } from '../src/enums/AttributeNames';
import { PgClientExtended, PgPoolOptionsParams } from '../src/internal-types';
import * as utils from '../src/utils';
import {
  ATTR_DB_NAMESPACE,
  ATTR_DB_SYSTEM_NAME,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  DB_SYSTEM_NAME_VALUE_POSTGRESQL,
} from '@opentelemetry/semantic-conventions';

const memoryExporter = new InMemorySpanExporter();

const CONFIG = {
  user: process.env.POSTGRES_USER || 'postgres',
  database: process.env.POSTGRES_DB || 'postgres',
  host: process.env.POSTGRES_HOST || 'localhost',
  port: process.env.POSTGRES_PORT
    ? parseInt(process.env.POSTGRES_PORT, 10)
    : 15432,
};

const getLatestSpan = () => {
  const spans = memoryExporter.getFinishedSpans();
  return spans[spans.length - 1];
};

describe('utils.ts', () => {
  const client = new pg.Client(CONFIG) as PgClientExtended;
  let contextManager: AsyncLocalStorageContextManager;
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
  });
  const tracer = provider.getTracer('external');

  const instrumentationConfig: PgInstrumentationConfig & InstrumentationConfig =
    {};

  beforeEach(() => {
    contextManager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(contextManager);
  });

  afterEach(() => {
    memoryExporter.reset();
    context.disable();
  });

  describe('.getQuerySpanName()', () => {
    const dummyQuery = {
      text: 'SELECT $1',
      values: ['hello'],
      name: 'select-placeholder-val',
    };

    it('uses prepared statement name when given, over query text', () => {
      assert.strictEqual(
        utils.getQuerySpanName('dbName', dummyQuery),
        'pg.query:select-placeholder-val dbName'
      );
    });

    it('falls back to parsing query text when no (valid) name is available', () => {
      assert.strictEqual(
        utils.getQuerySpanName('dbName', { ...dummyQuery, name: undefined }),
        'pg.query:SELECT dbName'
      );
    });

    it('normalizes operation names parsed from query text', () => {
      const queryUpperCase = { text: dummyQuery.text.toUpperCase() };
      const queryLowerCase = { text: dummyQuery.text.toLowerCase() };

      assert.strictEqual(
        utils.getQuerySpanName('dbName', queryUpperCase),
        utils.getQuerySpanName('dbName', queryLowerCase)
      );
    });

    it('ignores trailing semicolons when parsing operation names', () => {
      assert.strictEqual(
        utils.getQuerySpanName('dbName', { text: 'COMMIT;' }),
        'pg.query:COMMIT dbName'
      );
    });

    it('remove leading whitespaces when parsing operation names', () => {
      assert.strictEqual(
        utils.getQuerySpanName('dbName', { text: ' SELECT $1' }),
        'pg.query:SELECT dbName'
      );
    });

    it('remove trailing whitespaces when parsing operation names', () => {
      assert.strictEqual(
        utils.getQuerySpanName('dbName', { text: 'SELECT $1 ' }),
        'pg.query:SELECT dbName'
      );
    });

    it('remove leading and trailing whitespace when parsing operation names', () => {
      assert.strictEqual(
        utils.getQuerySpanName('dbName', { text: '  SELECT $1  ' }),
        'pg.query:SELECT dbName'
      );
    });

    it('omits db name if missing', () => {
      assert.strictEqual(
        utils.getQuerySpanName(undefined, dummyQuery),
        'pg.query:select-placeholder-val'
      );
    });

    it('should omit all info if the queryConfig is invalid', () => {
      assert.strictEqual(
        utils.getQuerySpanName('db-name-ignored', undefined),
        'pg.query'
      );
    });
  });

  describe('.shouldSkipInstrumentation()', () => {
    it('returns false when requireParentSpan=false', async () => {
      assert.strictEqual(
        utils.shouldSkipInstrumentation(instrumentationConfig),
        false
      );
    });

    it('returns false requireParentSpan=true and there is a parent span', async () => {
      const parent = tracer.startSpan('parentSpan');
      context.with(trace.setSpan(context.active(), parent), () => {
        assert.strictEqual(
          utils.shouldSkipInstrumentation({
            ...instrumentationConfig,
            requireParentSpan: true,
          }),
          false
        );
      });
    });

    it('returns true when requireParentSpan=true and there is no parent span', async () => {
      assert.strictEqual(
        utils.shouldSkipInstrumentation({
          ...instrumentationConfig,
          requireParentSpan: true,
        }),
        true
      );
    });
  });

  describe('.handleConfigQuery()', () => {
    const queryConfig = {
      text: 'SELECT $1::text',
      values: ['0'],
    };

    it('does not track pg.values by default', async () => {
      const querySpan = utils.handleConfigQuery.call(
        client,
        tracer,
        instrumentationConfig,
        queryConfig
      );
      querySpan.end();

      const readableSpan = getLatestSpan();

      const pgValues = readableSpan.attributes[AttributeNames.PG_VALUES];
      assert.strictEqual(pgValues, undefined);
    });

    it('tracks pg.values if enabled explicitly', async () => {
      const extPluginConfig: PgInstrumentationConfig & InstrumentationConfig = {
        ...instrumentationConfig,
        enhancedDatabaseReporting: true,
      };
      const querySpan = utils.handleConfigQuery.call(
        client,
        tracer,
        extPluginConfig,
        queryConfig
      );
      querySpan.end();

      const readableSpan = getLatestSpan();

      const pgValues = readableSpan.attributes[AttributeNames.PG_VALUES];
      assert.deepStrictEqual(pgValues, ['0']);
    });
  });

  describe('.getSemanticAttributesFromConnection()', () => {
    it('should set port attribute to undefined when port is not an integer', () => {
      assert.strictEqual(
        utils.getSemanticAttributesFromConnection({
          port: Infinity,
        })[ATTR_SERVER_PORT],
        undefined
      );
      assert.strictEqual(
        utils.getSemanticAttributesFromConnection({
          port: -Infinity,
        })[ATTR_SERVER_PORT],
        undefined
      );
      assert.strictEqual(
        utils.getSemanticAttributesFromConnection({
          port: NaN,
        })[ATTR_SERVER_PORT],
        undefined
      );
      assert.strictEqual(
        utils.getSemanticAttributesFromConnection({
          port: 1.234,
        })[ATTR_SERVER_PORT],
        undefined
      );
    });

    it('should set port attribute when port is an integer', () => {
      assert.strictEqual(
        utils.getSemanticAttributesFromConnection({
          port: 1234,
        })[ATTR_SERVER_PORT],
        1234
      );
      assert.strictEqual(
        utils.getSemanticAttributesFromConnection({
          port: Number.MAX_VALUE,
        })[ATTR_SERVER_PORT],
        Number.MAX_VALUE
      );
    });
  });

  describe('.getPoolName()', () => {
    it('creation of pool name based on pool config', () => {
      const dummyPool: PgPoolOptionsParams = {
        host: 'host_name',
        port: 1234,
        user: 'username',
        database: 'database_name',
        namespace: 'database_namespace',
        idleTimeoutMillis: 10,
        maxClient: 5,
        max: 5,
        maxUses: 5,
        allowExitOnIdle: true,
        maxLifetimeSeconds: 10,
      };

      assert.strictEqual(
        utils.getPoolName(dummyPool),
        'host_name:1234/database_name'
      );
    });

    it('falls back to unknown placeholders when pool config is empty', () => {
      assert.strictEqual(
        utils.getPoolName({} as PgPoolOptionsParams),
        'unknown_host:unknown_port/unknown_database'
      );
    });

    it('derives pool name from connectionString without leaking credentials', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString:
            'postgresql://secret_user:secret_pass@db.example.com:6543/users_db?sslmode=require',
        } as PgPoolOptionsParams),
        'db.example.com:6543/users_db'
      );
    });

    it('supports postgres:// scheme in connectionString', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'postgres://db.example.com:5433/orders_db',
        } as PgPoolOptionsParams),
        'db.example.com:5433/orders_db'
      );
    });

    it('gives connectionString precedence over individual host, port, and database fields', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString:
            'postgresql://user:pass@primary.example.com:6543/prod_db',
          host: 'fallback-host',
          port: 5432,
          database: 'fallback_db',
        } as PgPoolOptionsParams),
        'primary.example.com:6543/prod_db'
      );
    });

    it('uses unknown_port or falls back to pool.port when connectionString omits port', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'postgresql://db.example.com/users_db',
        } as PgPoolOptionsParams),
        'db.example.com:unknown_port/users_db'
      );

      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'postgresql://db.example.com/users_db',
          port: 5432,
        } as PgPoolOptionsParams),
        'db.example.com:5432/users_db'
      );
    });

    it('uses unknown_database or falls back to pool.database when connectionString omits database', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'postgresql://db.example.com:5432',
        } as PgPoolOptionsParams),
        'db.example.com:5432/unknown_database'
      );

      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'postgresql://db.example.com:5432/',
          database: 'fallback_db',
        } as PgPoolOptionsParams),
        'db.example.com:5432/fallback_db'
      );
    });

    it('handles unix socket host via query parameter or percent-encoded host', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString:
            'postgresql:///users_db?host=/var/run/postgresql&port=5432',
        } as PgPoolOptionsParams),
        '/var/run/postgresql:5432/users_db'
      );

      assert.strictEqual(
        utils.getPoolName({
          connectionString:
            'postgresql://user:pass@/users_db?host=/cloudsql/proj:reg:inst',
        } as PgPoolOptionsParams),
        '/cloudsql/proj:reg:inst:unknown_port/users_db'
      );

      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'postgresql://%2Fvar%2Frun%2Fpostgresql/users_db',
        } as PgPoolOptionsParams),
        '/var/run/postgresql:unknown_port/users_db'
      );
    });

    it('handles socket: URIs with pathname host and db query parameter', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'socket:/var/run/postgresql?db=orders',
        } as PgPoolOptionsParams),
        '/var/run/postgresql:unknown_port/orders'
      );

      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'socket:/var/run/postgresql?db=users&port=5432',
        } as PgPoolOptionsParams),
        '/var/run/postgresql:5432/users'
      );

      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'socket:///var/run/postgresql?db=orders',
        } as PgPoolOptionsParams),
        '/var/run/postgresql:unknown_port/orders'
      );
    });

    it('decodes percent-encoded database names with decodeURI matching pg-connection-string', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'postgresql://db.example.com:5432/my%20db',
        } as PgPoolOptionsParams),
        'db.example.com:5432/my db'
      );

      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'postgresql://db.example.com:5432/my%2Fdb',
        } as PgPoolOptionsParams),
        'db.example.com:5432/my%2Fdb'
      );
    });

    it('supports IPv6 hosts in connectionString', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'postgresql://[::1]:5432/mydb',
        } as PgPoolOptionsParams),
        '[::1]:5432/mydb'
      );
    });

    it('does not double-decode query host parameter', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'postgresql:///users_db?host=/tmp/my%2520sock',
        } as PgPoolOptionsParams),
        '/tmp/my%20sock:unknown_port/users_db'
      );
    });

    it('handles empty and non-string connectionString safely', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString: '',
          host: 'fallback-host',
          port: 5432,
          database: 'fallback_db',
        } as PgPoolOptionsParams),
        'fallback-host:5432/fallback_db'
      );

      assert.strictEqual(
        utils.getPoolName({
          connectionString: 123 as unknown as string,
          host: 'fallback-host',
          port: 5432,
          database: 'fallback_db',
        } as PgPoolOptionsParams),
        'fallback-host:5432/fallback_db'
      );
    });

    it('trims leading and trailing whitespace in connectionString', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString: '  postgresql://db.example.com:5432/users_db  ',
        } as PgPoolOptionsParams),
        'db.example.com:5432/users_db'
      );
    });

    it('ignores invalid, whitespace, zero, or out-of-range port query parameters', () => {
      for (const badPort of ['%20', '+', '0', '-1', '99999', 'abc']) {
        assert.strictEqual(
          utils.getPoolName({
            connectionString: `postgresql://db.example.com:5432/users_db?port=${badPort}`,
          } as PgPoolOptionsParams),
          'db.example.com:5432/users_db'
        );

        assert.strictEqual(
          utils.getPoolName({
            connectionString: `postgresql://db.example.com/users_db?port=${badPort}`,
            port: 6432,
          } as PgPoolOptionsParams),
          'db.example.com:6432/users_db'
        );
      }
    });

    it('does not leak credentials on malformed connectionString URIs', () => {
      for (const badConnStr of [
        'postgresql://user:p@/ss@localhost:5432/mydb',
        'postgresql://user:p@/a/b@localhost:5432/mydb',
        'postgresql://user:prefix@/SECRET_MARKER?tail@localhost:5432/mydb',
        'postgresql://user:prefix@/SECRET_MARKER#tail@localhost:5432/mydb',
        'postgresql:/user:SECRET_MARKER@db.example.com:5432/mydb',
        'socket:user:SECRET_MARKER@/var/run/postgresql?db=orders',
        'socket:/user:SECRET_MARKER@/var/run/postgresql?db=orders',
        'socket://user:1234/SECRET_MARKER@localhost:5432/mydb',
        'postgresql://user:1234/SECRET_MARKER@localhost:5432/mydb',
        'postgresql://user:1234/SECRET_MARKER@localhost:5432',
        'postgresql://user:1234/SECRET_MARKER@localhost',
        'postgresql://user:1234/SECRET_MARKER@[::1]',
        'postgresql://user:1234#SECRET_MARKER@localhost:5432/mydb',
        'postgresql://user:p@ss/123@localhost:5432/mydb',
      ]) {
        const result = utils.getPoolName({
          connectionString: badConnStr,
        } as PgPoolOptionsParams);
        assert.strictEqual(
          result,
          'unknown_host:unknown_port/unknown_database'
        );
        assert.ok(!result.includes('SECRET_MARKER'));
        assert.ok(!result.includes('p@'));
        assert.ok(!result.includes('ss'));
      }
    });

    it('falls back to individual fields or unknown placeholders for malformed connectionString', () => {
      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'not-a-valid-url',
        } as PgPoolOptionsParams),
        'unknown_host:unknown_port/unknown_database'
      );

      assert.strictEqual(
        utils.getPoolName({
          connectionString: 'not-a-valid-url',
          host: 'fallback-host',
          port: 5432,
          database: 'fallback_db',
        } as PgPoolOptionsParams),
        'fallback-host:5432/fallback_db'
      );
    });
  });

  describe('.getSemanticAttributesFromPoolConnection()', () => {
    it('extracts host, port, and database from connectionString with query overrides', () => {
      const attrs = utils.getSemanticAttributesFromPoolConnection({
        connectionString:
          'postgresql://secret_user:secret_pass@primary.example.com:5432/my%20db?host=override.example.com&port=6543',
        host: 'fallback-host',
        port: 1234,
        database: 'fallback_db',
        idleTimeoutMillis: 1000,
        maxClient: 10,
      } as PgPoolOptionsParams);

      assert.strictEqual(
        attrs[ATTR_DB_SYSTEM_NAME],
        DB_SYSTEM_NAME_VALUE_POSTGRESQL
      );
      assert.strictEqual(attrs[ATTR_SERVER_ADDRESS], 'override.example.com');
      assert.strictEqual(attrs[ATTR_SERVER_PORT], 6543);
      assert.strictEqual(attrs[ATTR_DB_NAMESPACE], 'my db');
      assert.strictEqual(attrs[AttributeNames.IDLE_TIMEOUT_MILLIS], 1000);
      assert.strictEqual(attrs[AttributeNames.MAX_CLIENT], 10);
    });

    it('supports socket: URIs and falls back on omitted or invalid fields', () => {
      const socketAttrs = utils.getSemanticAttributesFromPoolConnection({
        connectionString: 'socket:/var/run/postgresql?db=orders&port=5432',
      } as PgPoolOptionsParams);
      assert.strictEqual(socketAttrs[ATTR_SERVER_ADDRESS], '/var/run/postgresql');
      assert.strictEqual(socketAttrs[ATTR_SERVER_PORT], 5432);
      assert.strictEqual(socketAttrs[ATTR_DB_NAMESPACE], 'orders');

      const fallbackAttrs = utils.getSemanticAttributesFromPoolConnection({
        connectionString: 'postgresql://db.example.com/?port=%20',
        port: 5433,
        database: 'fallback_db',
      } as PgPoolOptionsParams);
      assert.strictEqual(fallbackAttrs[ATTR_SERVER_ADDRESS], 'db.example.com');
      assert.strictEqual(fallbackAttrs[ATTR_SERVER_PORT], 5433);
      assert.strictEqual(fallbackAttrs[ATTR_DB_NAMESPACE], 'fallback_db');
    });
  });

  describe('.getConnectionInfoFromPoolConnection()', () => {
    it('extracts connection info including user and query overrides from connectionString', () => {
      assert.deepStrictEqual(
        utils.getConnectionInfoFromPoolConnection({
          connectionString:
            'postgresql://alice%20smith:secret@db.example.com:5432/orders_db',
        } as PgPoolOptionsParams),
        {
          host: 'db.example.com',
          port: 5432,
          database: 'orders_db',
          user: 'alice smith',
        }
      );

      assert.deepStrictEqual(
        utils.getConnectionInfoFromPoolConnection({
          connectionString:
            'postgresql://alice:secret@db.example.com:5432/orders_db?user=bob',
        } as PgPoolOptionsParams),
        {
          host: 'db.example.com',
          port: 5432,
          database: 'orders_db',
          user: 'bob',
        }
      );
    });

    it('handles malformed percent-encoding in username and falls back on malformed connectionString', () => {
      assert.deepStrictEqual(
        utils.getConnectionInfoFromPoolConnection({
          connectionString:
            'postgresql://bad%ZZuser:secret@db.example.com:5432/orders_db',
        } as PgPoolOptionsParams),
        {
          host: 'db.example.com',
          port: 5432,
          database: 'orders_db',
          user: 'bad%ZZuser',
        }
      );

      assert.deepStrictEqual(
        utils.getConnectionInfoFromPoolConnection({
          connectionString:
            'socket:user:SECRET_MARKER@/var/run/postgresql?db=orders',
          host: 'fallback-host',
          port: 5432,
          database: 'fallback_db',
          user: 'fallback_user',
        } as PgPoolOptionsParams),
        {
          host: 'fallback-host',
          port: 5432,
          database: 'fallback_db',
          user: 'fallback_user',
        }
      );
    });
  });

  describe('.parseAndMaskConnectionString()', () => {
    it('should remove all auth information from connection string', () => {
      const connectionString =
        'postgresql://user:password123@localhost:5432/dbname';
      assert.strictEqual(
        utils.parseAndMaskConnectionString(connectionString),
        'postgresql://localhost:5432/dbname'
      );
    });

    it('should remove username when no password is present', () => {
      const connectionString = 'postgresql://user@localhost:5432/dbname';
      assert.strictEqual(
        utils.parseAndMaskConnectionString(connectionString),
        'postgresql://localhost:5432/dbname'
      );
    });

    it('should preserve connection string when no auth is present', () => {
      const connectionString = 'postgresql://localhost:5432/dbname';
      assert.strictEqual(
        utils.parseAndMaskConnectionString(connectionString),
        'postgresql://localhost:5432/dbname'
      );
    });

    it('should preserve query parameters while removing auth', () => {
      const connectionString =
        'postgresql://user:pass@localhost/dbname?sslmode=verify-full&application_name=myapp';
      assert.strictEqual(
        utils.parseAndMaskConnectionString(connectionString),
        'postgresql://localhost/dbname?sslmode=verify-full&application_name=myapp'
      );
    });

    it('should handle invalid connection string', () => {
      const connectionString = 'not-a-valid-url';
      assert.strictEqual(
        utils.parseAndMaskConnectionString(connectionString),
        'postgresql://localhost:5432/'
      );
    });
  });
});

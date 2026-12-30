/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  context,
  diag,
  DiagLogLevel,
  trace,
  DiagLogger,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { InstrumentationConfig } from '@opentelemetry/instrumentation';
import {
  TracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  AlwaysOffSampler,
} from '@opentelemetry/sdk-trace';
import * as assert from 'assert';
import * as pg from 'pg';
import { PgInstrumentationConfig } from '../src';
import { AttributeNames } from '../src/enums/AttributeNames';
import { PgClientExtended, PgPoolOptionsParams } from '../src/internal-types';
import * as utils from '../src/utils';
import {
  ATTR_DB_QUERY_TEXT,
  ATTR_SERVER_PORT,
} from '@opentelemetry/semantic-conventions';

/**
 * Installs a diag logger that records warnings, so that tests can assert the
 * instrumentation reported a failing hook rather than swallowing it.
 */
const captureDiagWarnings = () => {
  const warnings: string[] = [];
  const logger: DiagLogger = {
    error: () => {},
    warn: (message, ...args) => warnings.push([message, ...args].join(' ')),
    info: () => {},
    debug: () => {},
    verbose: () => {},
  };
  diag.setLogger(logger, DiagLogLevel.WARN);
  return warnings;
};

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
  const nonRecordingProvider = new TracerProvider({
    sampler: new AlwaysOffSampler(),
    spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
  });
  const nonRecordingTracer = nonRecordingProvider.getTracer('external');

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

    it('omits the db name when the query text has no command', () => {
      assert.strictEqual(
        utils.getQuerySpanName('db-name-ignored', { text: '-- ping' }),
        'pg.query'
      );
    });

    it('should omit all info if the queryConfig is invalid', () => {
      assert.strictEqual(
        utils.getQuerySpanName('db-name-ignored', undefined),
        'pg.query'
      );
    });
  });

  describe('.parseNormalizedOperationName()', () => {
    for (const [text, expected] of [
      ['  SELECT  ', 'SELECT'],
      ['COMMIT;', 'COMMIT'],
      ["SELECT\t'x' FROM t", 'SELECT'],
      ["SELECT\n'secret'", 'SELECT'],
      ["UPDATE\r\nt SET c='x'", 'UPDATE'],
      ["SELECT'hunter2'", 'SELECT'],
      ["VALUES('hunter2')", 'VALUES'],
      ['SELECT$$hunter2$$', 'SELECT'],
      ['select-42', 'SELECT'],
      ['(SELECT 1) UNION (SELECT 2)', 'SELECT'],
      ['/*hunter2*/SELECT 1', 'SELECT'],
      ['/* a /* b */ hunter2 */ SELECT 1', 'SELECT'],
      ['-- hunter2\nSELECT 1', 'SELECT'],
      ["'hunter2'", ''],
      ['-- hunter2', ''],
      ['', ''],
    ]) {
      it(`returns ${JSON.stringify(expected)} for ${JSON.stringify(text)}`, () => {
        assert.strictEqual(utils.parseNormalizedOperationName(text), expected);
      });
    }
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

  describe('.sanitizeQueryText()', () => {
    const query = "SELECT * FROM t WHERE a = 'secret' AND b = 42";

    afterEach(() => {
      diag.disable();
    });

    it('applies the default hook when sanitization is not configured', () => {
      assert.strictEqual(
        utils.sanitizeQueryText(query, {}),
        'SELECT * FROM t WHERE a = ? AND b = ?'
      );
    });

    it('returns the query unchanged when skipQueryTextSanitization is true', () => {
      assert.strictEqual(
        utils.sanitizeQueryText(query, { skipQueryTextSanitization: true }),
        query
      );
    });

    for (const value of ['false', 'true', 1]) {
      it(`sanitizes when skipQueryTextSanitization is ${JSON.stringify(value)} rather than a boolean`, () => {
        assert.strictEqual(
          utils.sanitizeQueryText(query, {
            skipQueryTextSanitization: value as unknown as boolean,
          }),
          'SELECT * FROM t WHERE a = ? AND b = ?'
        );
      });
    }

    it('applies a custom hook to the raw query text', () => {
      const seen: string[] = [];
      const sanitized = utils.sanitizeQueryText(query, {
        queryTextSanitizationHook: text => {
          seen.push(text);
          return 'REDACTED';
        },
      });

      assert.strictEqual(sanitized, 'REDACTED');
      assert.deepStrictEqual(seen, [query]);
    });

    it('does not call the hook when sanitization is skipped', () => {
      let called = false;
      utils.sanitizeQueryText(query, {
        skipQueryTextSanitization: true,
        queryTextSanitizationHook: text => {
          called = true;
          return text;
        },
      });

      assert.strictEqual(called, false);
    });

    it('omits the text and warns when the hook throws', () => {
      const warnings = captureDiagWarnings();
      const sanitized = utils.sanitizeQueryText(query, {
        queryTextSanitizationHook: () => {
          throw new Error('hook failure');
        },
      });

      assert.strictEqual(sanitized, undefined);
      assert.strictEqual(warnings.length, 1);
      assert.ok(warnings[0].includes('queryTextSanitizationHook'));
      assert.ok(warnings[0].includes('hook failure'));
    });

    it('omits the text and handles the rejection when the hook is async', async () => {
      const warnings = captureDiagWarnings();
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      // Mocha's own listener would fail the run before this could assert.
      const listeners = process.listeners('unhandledRejection');
      process.removeAllListeners('unhandledRejection');
      process.on('unhandledRejection', onUnhandled);
      try {
        const sanitized = utils.sanitizeQueryText(query, {
          queryTextSanitizationHook: (async () => {
            throw new Error('hook failure');
          }) as unknown as (q: string) => string,
        });
        // Unhandled rejections are reported once the microtask queue drains.
        await new Promise(resolve => setImmediate(resolve));

        assert.strictEqual(sanitized, undefined);
        assert.deepStrictEqual(unhandled, []);
        assert.strictEqual(warnings.length, 1);
        assert.ok(warnings[0].includes('synchronous'));
      } finally {
        process.removeListener('unhandledRejection', onUnhandled);
        listeners.forEach(l => process.on('unhandledRejection', l));
      }
    });

    for (const [description, value] of [
      ['a non-string', 42],
      ['nothing', undefined],
      ['null', null],
    ] as const) {
      it(`omits the text and warns when the hook returns ${description}`, () => {
        const warnings = captureDiagWarnings();
        const sanitized = utils.sanitizeQueryText(query, {
          queryTextSanitizationHook: (() => value) as unknown as (
            q: string
          ) => string,
        });

        assert.strictEqual(sanitized, undefined);
        assert.strictEqual(warnings.length, 1);
        assert.ok(warnings[0].includes('non-string'));
      });
    }

    it('omits the text when sanitization leaves it empty', () => {
      assert.strictEqual(
        utils.sanitizeQueryText(query, {
          queryTextSanitizationHook: () => '',
        }),
        undefined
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

    it('does not apply the default hook to the text of a parameterized query', () => {
      const querySpan = utils.handleConfigQuery.call(
        client,
        tracer,
        instrumentationConfig,
        { text: "SELECT $1::text WHERE label = 'literal'", values: ['0'] }
      );
      querySpan.end();

      assert.strictEqual(
        getLatestSpan().attributes[ATTR_DB_QUERY_TEXT],
        "SELECT $1::text WHERE label = 'literal'"
      );
    });

    it('applies a custom hook to the text of a parameterized query', () => {
      const querySpan = utils.handleConfigQuery.call(
        client,
        tracer,
        {
          ...instrumentationConfig,
          queryTextSanitizationHook: () => 'REDACTED',
        },
        queryConfig
      );
      querySpan.end();

      assert.strictEqual(
        getLatestSpan().attributes[ATTR_DB_QUERY_TEXT],
        'REDACTED'
      );
    });

    it('records parameterized text verbatim when sanitization is skipped, even with a custom hook', () => {
      const querySpan = utils.handleConfigQuery.call(
        client,
        tracer,
        {
          ...instrumentationConfig,
          skipQueryTextSanitization: true,
          queryTextSanitizationHook: () => 'REDACTED',
        },
        queryConfig
      );
      querySpan.end();

      assert.strictEqual(
        getLatestSpan().attributes[ATTR_DB_QUERY_TEXT],
        queryConfig.text
      );
    });

    it('sanitizes the text of a query given an empty values array', () => {
      const querySpan = utils.handleConfigQuery.call(
        client,
        tracer,
        instrumentationConfig,
        { text: "SELECT * FROM t WHERE label = 'literal'", values: [] }
      );
      querySpan.end();

      assert.strictEqual(
        getLatestSpan().attributes[ATTR_DB_QUERY_TEXT],
        'SELECT * FROM t WHERE label = ?'
      );
    });

    it('sanitizes the text of a query without values', () => {
      const querySpan = utils.handleConfigQuery.call(
        client,
        tracer,
        instrumentationConfig,
        { text: "SELECT 'secret'::text" }
      );
      querySpan.end();

      assert.strictEqual(
        getLatestSpan().attributes[ATTR_DB_QUERY_TEXT],
        'SELECT ?::text'
      );
    });

    it('sanitizes the text of a named statement without values', () => {
      const querySpan = utils.handleConfigQuery.call(
        client,
        tracer,
        instrumentationConfig,
        { name: 'a-plan', text: "SELECT * FROM t WHERE label = 'literal'" }
      );
      querySpan.end();

      const { attributes } = getLatestSpan();
      assert.strictEqual(
        attributes[ATTR_DB_QUERY_TEXT],
        'SELECT * FROM t WHERE label = ?'
      );
      assert.strictEqual(attributes[AttributeNames.PG_PLAN], 'a-plan');
    });

    it('omits only the query text when the sanitization hook fails', () => {
      const querySpan = utils.handleConfigQuery.call(
        client,
        tracer,
        {
          ...instrumentationConfig,
          queryTextSanitizationHook: () => {
            throw new Error('hook failure');
          },
        },
        { text: queryConfig.text, name: 'a-plan' }
      );
      querySpan.end();

      const readableSpan = getLatestSpan();
      assert.strictEqual(
        readableSpan.attributes[ATTR_DB_QUERY_TEXT],
        undefined
      );
      // The rest of the span is unaffected: a failing hook withholds one
      // attribute rather than degrading the span.
      assert.strictEqual(
        readableSpan.attributes[AttributeNames.PG_PLAN],
        'a-plan'
      );
      assert.strictEqual(
        readableSpan.attributes[ATTR_SERVER_PORT],
        CONFIG.port
      );
    });

    it('does not run the sanitization hook for a non-recording span', () => {
      let called = false;
      const querySpan = utils.handleConfigQuery.call(
        client,
        nonRecordingTracer,
        {
          ...instrumentationConfig,
          queryTextSanitizationHook: (text: string) => {
            called = true;
            return text;
          },
        },
        queryConfig
      );
      querySpan.end();

      assert.strictEqual(called, false);
    });

    it('does not convert values for a non-recording span', () => {
      let converted = false;
      const value = {
        toPostgres: () => {
          converted = true;
          return 'x';
        },
      };
      const querySpan = utils.handleConfigQuery.call(
        client,
        nonRecordingTracer,
        {
          ...instrumentationConfig,
          enhancedDatabaseReporting: true,
        },
        { ...queryConfig, values: [value] }
      );

      querySpan.end();

      assert.strictEqual(converted, false);
    });
  });

  describe('.sanitizedErrorMessage()', () => {
    for (const error of [
      new Error('Query read timeout'),
      new Error('Connection terminated'),
      new Error('Connection terminated unexpectedly'),
      new Error(
        'Client has encountered a connection error and is not queryable'
      ),
      new Error('Client was closed and is not queryable'),
      new TypeError('Client was passed a null or undefined query'),
      new Error('Query values must be an array'),
      new Error(
        'A query must have either text or a name. Supplying neither is unsupported.'
      ),
    ]) {
      it(`keeps the fixed pg client message "${error.message}"`, () => {
        assert.strictEqual(utils.sanitizedErrorMessage(error), error.message);
      });
    }

    it('omits a message that is not a known client message', () => {
      // A type parser's exception reaches the span without a code, and can
      // quote the row it failed on.
      let error: unknown;
      try {
        JSON.parse('hunter2');
      } catch (e) {
        error = e;
      }
      assert.ok((error as Error).message.includes('hunter2'));
      assert.strictEqual(
        utils.sanitizedErrorMessage(error),
        "PostgreSQL error of type 'SyntaxError' occurred (code: UNKNOWN)"
      );
    });

    it('omits a message that only contains a known client message', () => {
      assert.strictEqual(
        utils.sanitizedErrorMessage(new Error("Query read timeout: 'hunter2'")),
        "PostgreSQL error of type 'Error' occurred (code: UNKNOWN)"
      );
    });

    it('reports the code of an error that has one', () => {
      const error = Object.assign(new Error('Query read timeout'), {
        code: 'P0001',
      });
      assert.strictEqual(
        utils.sanitizedErrorMessage(error),
        "PostgreSQL error of type 'Error' occurred (code: P0001)"
      );
    });

    it('accepts a thrown value that is not an object', () => {
      for (const value of [undefined, null, 'hunter2']) {
        assert.ok(!utils.sanitizedErrorMessage(value).includes('hunter2'));
      }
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

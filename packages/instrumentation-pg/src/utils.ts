/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  context,
  trace,
  Span,
  SpanStatusCode,
  Tracer,
  SpanKind,
  diag,
  UpDownCounter,
  Attributes,
} from '@opentelemetry/api';
import { AttributeNames } from './enums/AttributeNames';
import {
  ATTR_ERROR_TYPE,
  ATTR_DB_SYSTEM_NAME,
  ATTR_DB_NAMESPACE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_DB_QUERY_TEXT,
  DB_SYSTEM_NAME_VALUE_POSTGRESQL,
} from '@opentelemetry/semantic-conventions';
import {
  ATTR_DB_CLIENT_CONNECTION_POOL_NAME,
  ATTR_DB_CLIENT_CONNECTION_STATE,
  DB_CLIENT_CONNECTION_STATE_VALUE_USED,
  DB_CLIENT_CONNECTION_STATE_VALUE_IDLE,
} from './semconv';
import {
  PgClientExtended,
  PostgresCallback,
  PgPoolCallback,
  PgPoolExtended,
  PgParsedConnectionParams,
  PgPoolOptionsParams,
} from './internal-types';
import { PgConnectionHookInformation, PgInstrumentationConfig } from './types';
import type * as pgTypes from 'pg';
import { safeExecuteInTheMiddle } from '@opentelemetry/instrumentation';
import { sanitizeSql } from '@opentelemetry/sql-common';
import { SpanNames } from './enums/SpanNames';

/**
 * Helper function to get a low cardinality span name from whatever info we have
 * about the query.
 *
 * This is tricky, because we don't have most of the information (table name,
 * operation name, etc) the spec recommends using to build a low-cardinality
 * value w/o parsing. So, we use db.name and assume that, if the query's a named
 * prepared statement, those `name` values will be low cardinality. If we don't
 * have a named prepared statement, we try to parse an operation (despite the
 * spec's warnings).
 *
 * @params dbName The name of the db against which this query is being issued,
 *   which could be missing if no db name was given at the time that the
 *   connection was established.
 * @params queryConfig Information we have about the query being issued, typed
 *   to reflect only the validation we've actually done on the args to
 *   `client.query()`. This will be undefined if `client.query()` was called
 *   with invalid arguments.
 */
export function getQuerySpanName(
  dbName: string | undefined,
  queryConfig?: { text: string; name?: unknown }
) {
  // NB: when there is nothing to put before the dbName, we omit the dbName too,
  // so that someone (or some tool) reading the span name doesn't misinterpret
  // the dbName as being a prepared statement or sql command name.
  if (!queryConfig) return SpanNames.QUERY_PREFIX;

  // Either the name of a prepared statement; or an attempted parse
  // of the SQL command, normalized to uppercase; or empty if unknown.
  const command =
    typeof queryConfig.name === 'string' && queryConfig.name
      ? queryConfig.name
      : parseNormalizedOperationName(queryConfig.text);
  if (!command) return SpanNames.QUERY_PREFIX;

  return `${SpanNames.QUERY_PREFIX}:${command}${dbName ? ` ${dbName}` : ''}`;
}

const LEADING_KEYWORD = /^[\s(]*([A-Za-z]+)/;

/**
 * Returns the leading word of a statement, in upper case, or an empty string if
 * it does not start with one. This is the command when the statement is valid.
 * Safe to use where the query text is not: the result never includes the
 * contents of a quoted literal or any part of a comment.
 */
export function parseNormalizedOperationName(queryText: string) {
  // Comments are left to the sanitizer because they nest, which a pattern
  // cannot follow. They do not count towards the limit, so a small one is enough
  // to reach the first word.
  const match =
    LEADING_KEYWORD.exec(queryText) ??
    LEADING_KEYWORD.exec(
      sanitizeSql(queryText, { dialect: 'postgresql', maxLength: 64 })
    );
  return match ? match[1].toUpperCase() : '';
}

export function parseAndMaskConnectionString(connectionString: string): string {
  try {
    // Parse the connection string
    const url = new URL(connectionString);

    // Remove all auth information (username and password)
    url.username = '';
    url.password = '';

    return url.toString();
  } catch (e) {
    // If parsing fails, return a generic connection string
    return 'postgresql://localhost:5432/';
  }
}

export function getConnectionString(
  params: PgParsedConnectionParams | PgPoolOptionsParams
) {
  if ('connectionString' in params && params.connectionString) {
    return parseAndMaskConnectionString(params.connectionString);
  }
  const host = params.host || 'localhost';
  const port = params.port || 5432;
  const database = params.database || '';
  return `postgresql://${host}:${port}/${database}`;
}

function getPort(port: number | undefined): number | undefined {
  // Port may be NaN as parseInt() is used on the value, passing null will result in NaN being parsed.
  // https://github.com/brianc/node-postgres/blob/2a8efbee09a284be12748ed3962bc9b816965e36/packages/pg/lib/connection-parameters.js#L66
  if (Number.isInteger(port)) {
    return port;
  }

  // Unable to find the default used in pg code, so falling back to 'undefined'.
  return undefined;
}

export function getSemanticAttributesFromConnection(
  params: PgParsedConnectionParams
) {
  const attributes: Attributes = {
    [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_POSTGRESQL,
    [ATTR_DB_NAMESPACE]: params.database,
    [ATTR_SERVER_ADDRESS]: params.host,
    [ATTR_SERVER_PORT]: getPort(params.port),
  };

  return attributes;
}

export function getSemanticAttributesFromPoolConnection(
  params: PgPoolOptionsParams
) {
  let url: URL | undefined;
  try {
    url = params.connectionString
      ? new URL(params.connectionString)
      : undefined;
  } catch (e) {
    url = undefined;
  }
  const attributes: Attributes = {
    [AttributeNames.IDLE_TIMEOUT_MILLIS]: params.idleTimeoutMillis,
    [AttributeNames.MAX_CLIENT]: params.maxClient,
    [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_POSTGRESQL,
    [ATTR_DB_NAMESPACE]: url?.pathname.slice(1) ?? params.database,
    [ATTR_SERVER_ADDRESS]: url?.hostname ?? params.host,
    [ATTR_SERVER_PORT]: Number(url?.port) || getPort(params.port),
  };

  return attributes;
}

export function getConnectionInfoFromPoolConnection(
  params: PgPoolOptionsParams
): PgConnectionHookInformation['connection'] {
  let url: URL | undefined;
  try {
    url = params.connectionString
      ? new URL(params.connectionString)
      : undefined;
  } catch (e) {
    url = undefined;
  }

  return {
    database: url?.pathname.slice(1) ?? params.database,
    host: url?.hostname ?? params.host,
    port: Number(url?.port) || getPort(params.port),
    user: (url && decodeURIComponent(url.username)) || params.user,
  };
}

export function handleConnectionHook(
  instrumentationConfig: PgInstrumentationConfig,
  span: Span,
  getConnection: () => PgConnectionHookInformation['connection'],
  onError: (err: Error) => void
) {
  const { connectionHook } = instrumentationConfig;
  if (typeof connectionHook !== 'function') {
    return;
  }

  safeExecuteInTheMiddle(
    () => {
      connectionHook(span, { connection: getConnection() });
    },
    err => {
      if (err) {
        onError(err);
      }
    },
    true
  );
}

export function shouldSkipInstrumentation(
  instrumentationConfig: PgInstrumentationConfig
) {
  return (
    instrumentationConfig.requireParentSpan === true &&
    trace.getSpan(context.active()) === undefined
  );
}

function defaultQueryTextSanitizationHook(query: string): string {
  return sanitizeSql(query, { dialect: 'postgresql' });
}

/**
 * Resolves the value for the `db.query.text` attribute, returning undefined
 * when the attribute should be left off the span. The text is returned unchanged
 * when `skipQueryTextSanitization` is true, and otherwise passed through the
 * configured hook or the default. Whether the query is parameterized is left to
 * the caller to consider.
 */
export function sanitizeQueryText(
  text: string,
  instrumentationConfig: PgInstrumentationConfig
): string | undefined {
  // Compared strictly so that a value of the wrong type, such as the string
  // 'false', leaves sanitization on.
  if (instrumentationConfig.skipQueryTextSanitization === true) {
    return text;
  }

  const hook =
    instrumentationConfig.queryTextSanitizationHook ??
    defaultQueryTextSanitizationHook;

  // A hook that fails is treated as a refusal to record the text. Falling back to
  // the raw text would turn a bug in the hook into a data leak.
  let sanitized: unknown;
  try {
    sanitized = hook(text);
  } catch (err) {
    diag.warn(
      'Error running queryTextSanitizationHook, omitting the db.query.text attribute',
      err
    );
    return undefined;
  }

  if (typeof sanitized !== 'string') {
    // The value may be a promise, whose rejection would otherwise go unhandled
    // and could end the process.
    Promise.resolve(sanitized).catch(() => {});
    diag.warn(
      'queryTextSanitizationHook returned a non-string value (it must be synchronous), omitting the db.query.text attribute'
    );
    return undefined;
  }

  return sanitized === '' ? undefined : sanitized;
}

// Create a span from our normalized queryConfig object,
// or return a basic span if no queryConfig was given/could be created.
export function handleConfigQuery(
  this: PgClientExtended,
  tracer: Tracer,
  instrumentationConfig: PgInstrumentationConfig,
  queryConfig?: { text: string; values?: unknown; name?: unknown }
) {
  // Create child span.
  const { connectionParameters } = this;
  const dbName = connectionParameters.database;

  const spanName = getQuerySpanName(dbName, queryConfig);
  const span = tracer.startSpan(spanName, {
    kind: SpanKind.CLIENT,
    attributes: getSemanticAttributesFromConnection(connectionParameters),
  });

  // A span that is not recording drops its attributes, so computing them would be
  // wasted work.
  if (!queryConfig || !span.isRecording()) {
    return span;
  }

  // Set attributes
  if (queryConfig.text) {
    // An empty array is not a parameterized call: nothing travels beside the
    // text, so the text has no assurance of having been kept free of values.
    const isParameterized =
      Array.isArray(queryConfig.values) && queryConfig.values.length > 0;

    // Only the default is withheld from parameterized text, which the
    // semantic conventions advise against sanitizing. A hook is an explicit
    // request to decide what gets recorded, so it sees every query.
    const recordAsIs =
      isParameterized && !instrumentationConfig.queryTextSanitizationHook;
    const queryText = recordAsIs
      ? queryConfig.text
      : sanitizeQueryText(queryConfig.text, instrumentationConfig);
    if (queryText !== undefined) {
      span.setAttribute(ATTR_DB_QUERY_TEXT, queryText);
    }
  }

  if (
    instrumentationConfig.enhancedDatabaseReporting &&
    Array.isArray(queryConfig.values)
  ) {
    try {
      const convertedValues = queryConfig.values.map(value => {
        if (value == null) {
          return 'null';
        } else if (value instanceof Buffer) {
          return value.toString();
        } else if (typeof value === 'object') {
          if (typeof value.toPostgres === 'function') {
            return value.toPostgres();
          }
          return JSON.stringify(value);
        } else {
          //string, number
          return value.toString();
        }
      });
      span.setAttribute(AttributeNames.PG_VALUES, convertedValues);
    } catch (e) {
      diag.error('failed to stringify ', queryConfig.values, e);
    }
  }

  // Set plan name attribute, if present
  if (typeof queryConfig.name === 'string') {
    span.setAttribute(AttributeNames.PG_PLAN, queryConfig.name);
  }

  return span;
}

export function handleExecutionResult(
  config: PgInstrumentationConfig,
  span: Span,
  pgResult: pgTypes.QueryResult | pgTypes.QueryArrayResult | unknown
) {
  if (typeof config.responseHook === 'function') {
    safeExecuteInTheMiddle(
      () => {
        config.responseHook!(span, {
          data: pgResult as pgTypes.QueryResult | pgTypes.QueryArrayResult,
        });
      },
      err => {
        if (err) {
          diag.error('Error running response hook', err);
        }
      },
      true
    );
  }
}

export function patchCallback(
  instrumentationConfig: PgInstrumentationConfig,
  span: Span,
  cb: PostgresCallback,
  attributes: Attributes,
  recordDuration: { (): void }
): PostgresCallback {
  return function patchedCallback(
    this: PgClientExtended,
    err: Error,
    res: object
  ) {
    if (err) {
      if (Object.prototype.hasOwnProperty.call(err, 'code')) {
        attributes[ATTR_ERROR_TYPE] = (err as any)['code'];
      }
      if (err instanceof Error) {
        span.recordException(sanitizedErrorMessage(err));
      }
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: sanitizedErrorMessage(err),
      });
    } else {
      handleExecutionResult(instrumentationConfig, span, res);
    }

    recordDuration();
    span.end();
    cb.call(this, err, res);
  };
}

export function getPoolName(pool: PgPoolOptionsParams): string {
  let poolName = '';
  poolName += (pool?.host ? `${pool.host}` : 'unknown_host') + ':';
  poolName += (pool?.port ? `${pool.port}` : 'unknown_port') + '/';
  poolName += pool?.database ? `${pool.database}` : 'unknown_database';

  return poolName.trim();
}

export interface poolConnectionsCounter {
  used: number;
  idle: number;
  pending: number;
}

export function updateCounter(
  poolName: string,
  pool: PgPoolExtended,
  connectionCount: UpDownCounter,
  connectionPendingRequests: UpDownCounter,
  latestCounter: poolConnectionsCounter
): poolConnectionsCounter {
  const all = pool.totalCount;
  const pending = pool.waitingCount;
  const idle = pool.idleCount;
  const used = all - idle;

  connectionCount.add(used - latestCounter.used, {
    [ATTR_DB_CLIENT_CONNECTION_STATE]: DB_CLIENT_CONNECTION_STATE_VALUE_USED,
    [ATTR_DB_CLIENT_CONNECTION_POOL_NAME]: poolName,
  });

  connectionCount.add(idle - latestCounter.idle, {
    [ATTR_DB_CLIENT_CONNECTION_STATE]: DB_CLIENT_CONNECTION_STATE_VALUE_IDLE,
    [ATTR_DB_CLIENT_CONNECTION_POOL_NAME]: poolName,
  });

  connectionPendingRequests.add(pending - latestCounter.pending, {
    [ATTR_DB_CLIENT_CONNECTION_POOL_NAME]: poolName,
  });

  return { used: used, idle: idle, pending: pending };
}

export function patchCallbackPGPool(
  span: Span,
  cb: PgPoolCallback
): PgPoolCallback {
  return function patchedCallback(
    this: PgPoolExtended,
    err: Error,
    res: object,
    done: any
  ) {
    if (err) {
      if (err instanceof Error) {
        span.recordException(sanitizedErrorMessage(err));
      }
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: err.message,
      });
    }
    span.end();
    cb.call(this, err, res, done);
  };
}

export function patchClientConnectCallback(span: Span, cb: Function): Function {
  return function patchedClientConnectCallback(
    this: pgTypes.Client,
    err: Error
  ) {
    if (err) {
      if (err instanceof Error) {
        span.recordException(sanitizedErrorMessage(err));
      }
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: err.message,
      });
    }
    span.end();
    cb.apply(this, arguments);
  };
}

/**
 * Attempt to get a message string from a thrown value, while being quite
 * defensive, to recognize the fact that, in JS, any kind of value (even
 * primitives) can be thrown.
 */
export function getErrorMessage(e: unknown) {
  return typeof e === 'object' && e !== null && 'message' in e
    ? String((e as { message?: unknown }).message)
    : undefined;
}

export function isObjectWithTextString(it: unknown): it is ObjectWithText {
  return (
    typeof it === 'object' &&
    typeof (it as null | { text?: unknown })?.text === 'string'
  );
}

export type ObjectWithText = {
  text: string;
  [k: string]: unknown;
};

/**
 * Messages of errors that `pg` raises itself on the way to running a query.
 */
const FIXED_CLIENT_MESSAGES: ReadonlySet<unknown> = new Set([
  'A query must have either text or a name. Supplying neither is unsupported.',
  'Client has encountered a connection error and is not queryable',
  'Client was closed and is not queryable',
  'Client was passed a null or undefined query',
  'Connection terminated',
  'Connection terminated unexpectedly',
  'Query read timeout',
  'Query values must be an array',
]);

/**
 * Returns a message for the error that is safe to record: the original message
 * if it is one of the fixed messages of the `pg` client, and otherwise only the
 * error type and code.
 */
export function sanitizedErrorMessage(error: unknown): string {
  // Only an exact match shows that a message carries no data. The absence of a
  // code does not, because errors raised while reading a result have none and
  // can quote the values being read.
  const message = (error as any)?.message;
  if ((error as any)?.code == null && FIXED_CLIENT_MESSAGES.has(message)) {
    return message;
  }

  const name = (error as any)?.name ?? 'PostgreSQLError';
  const code = (error as any)?.code ?? 'UNKNOWN';

  return `PostgreSQL error of type '${name}' occurred (code: ${code})`;
}

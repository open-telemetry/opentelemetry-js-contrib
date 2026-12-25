/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type * as pgTypes from 'pg';
import type * as api from '@opentelemetry/api';
import { InstrumentationConfig } from '@opentelemetry/instrumentation';

export interface PgResponseHookInformation {
  data: pgTypes.QueryResult | pgTypes.QueryArrayResult;
}

export interface PgInstrumentationExecutionResponseHook {
  (span: api.Span, responseInfo: PgResponseHookInformation): void;
}

export interface PgRequestHookInformation {
  query: {
    text: string;
    name?: string;
    values?: unknown[];
  };
  connection: {
    database?: string;
    host?: string;
    port?: number;
    user?: string;
  };
}

export interface PgInstrumentationExecutionRequestHook {
  (span: api.Span, queryInfo: PgRequestHookInformation): void;
}

export interface PgInstrumentationQueryTextSanitizationHook {
  (query: string): string;
}

export interface PgConnectionHookInformation {
  connection: {
    database?: string;
    host?: string;
    port?: number;
    user?: string;
  };
}

export interface PgInstrumentationConnectionHook {
  (span: api.Span, connectionInfo: PgConnectionHookInformation): void;
}

export interface PgInstrumentationConfig extends InstrumentationConfig {
  /**
   * If true, an attribute containing the query's parameters will be attached
   * the spans generated to represent the query.
   */
  enhancedDatabaseReporting?: boolean;

  /**
   * If true, the `db.query.text` attribute is recorded as-is and
   * {@link queryTextSanitizationHook} is not called.
   *
   * @default false
   * @see queryTextSanitizationHook
   */
  skipQueryTextSanitization?: boolean;

  /**
   * Hook that sanitizes the query text before it is recorded as the
   * `db.query.text` attribute. Called for every query whose span is recording,
   * parameterized or not, unless {@link skipQueryTextSanitization} is true.
   * Never applied to the query sent to the server or to the text passed to
   * {@link requestHook}.
   *
   * When unset, `sanitizeSql` from `@opentelemetry/sql-common` is applied, and
   * only to queries without parameter values. It replaces string and numeric
   * literals with `?` while preserving parameter placeholders, identifiers and
   * the keywords `TRUE`, `FALSE` and `NULL`. A custom hook can build on it.
   *
   * The hook must be synchronous. If it throws or returns an empty string or
   * something other than a string, `db.query.text` is omitted rather than
   * falling back to the raw text. An error it throws is logged through the API
   * diagnostic logger, so its message should not quote the query.
   *
   * @default undefined
   */
  queryTextSanitizationHook?: PgInstrumentationQueryTextSanitizationHook;

  /**
   * Hook that allows adding custom span attributes or updating the
   * span's name based on the data about the query to execute.
   *
   * @default undefined
   */
  requestHook?: PgInstrumentationExecutionRequestHook;

  /**
   * Hook that allows adding custom span attributes based on the data about
   * the connection being established. It is called for `pg.connect` and
   * `pg-pool.connect` spans, which `requestHook` is not called for.
   *
   * @default undefined
   */
  connectionHook?: PgInstrumentationConnectionHook;

  /**
   * Hook that allows adding custom span attributes based on the data
   * returned from "query" Pg actions.
   *
   * @default undefined
   */
  responseHook?: PgInstrumentationExecutionResponseHook;

  /**
   * If true, requires a parent span to create new spans.
   *
   * @default false
   */
  requireParentSpan?: boolean;

  /**
   * If true, queries are modified to also include a comment with
   * the tracing context, following the {@link https://github.com/open-telemetry/opentelemetry-sqlcommenter sqlcommenter} format
   */
  addSqlCommenterCommentToQueries?: boolean;

  /**
   * If true, `pg.connect` and `pg-pool.connect` spans will not be created.
   * Query spans and pool metrics are still recorded.
   *
   * @default false
   */
  ignoreConnectSpans?: boolean;

  /**
   * If true, injects the current span's W3C traceparent into the PostgreSQL
   * session via `SET application_name` before each query.
   *
   * NOTE: This adds an extra `SET application_name` round-trip to the
   * connection before each user query. The SET must complete before pg's
   * internal queue dispatches the user's query, so expect roughly double
   * the number of network round-trips when this option is enabled.
   *
   * @default false
   */
  enableTraceContextPropagation?: boolean;
}

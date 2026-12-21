# OpenTelemetry Postgres Instrumentation for Node.js

[![NPM Published Version][npm-img]][npm-url]
[![Apache License][license-image]][license-image]

This module provides automatic instrumentation for the [`pg`](https://github.com/brianc/node-postgres)module.

If total installation size is not constrained, it is recommended to use the [`@opentelemetry/auto-instrumentations-node`](https://www.npmjs.com/package/@opentelemetry/auto-instrumentations-node) bundle with [@opentelemetry/sdk-node](https://www.npmjs.com/package/@opentelemetry/sdk-node) for the most seamless instrumentation experience.

Compatible with OpenTelemetry JS API and SDK `1.0+`.

## Installation

```bash
npm install --save @opentelemetry/instrumentation-pg
```

### Supported Versions

- [`pg`](https://www.npmjs.com/package/pg) versions `>=8.0.3 <9`
- [`pg-pool`](https://www.npmjs.com/package/pg-pool) versions `>=2.0.0 <4`

## Usage

```js
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { PgInstrumentation } = require('@opentelemetry/instrumentation-pg');

const sdk = new NodeSDK({
  instrumentations: [
    new PgInstrumentation(),
  ],
});
sdk.start();
process.once('beforeExit', async () => { await sdk.shutdown(); });
```

PgInstrumentation contains both pg and [`pg.Pool`](https://node-postgres.com/api/pool) so it will be instrumented automatically.

### Span Types Created

This instrumentation creates the following span types:

| Span Name | Description | When Created |
| --------- | ----------- | ------------ |
| `pg.query:<OPERATION> <database>` | Database query execution | When `client.query()` is called |
| `pg.connect` | Client connection to database | When `new Client().connect()` is called directly |
| `pg-pool.connect` | Pool connection acquisition wait time | When acquiring a connection from `pg-pool` |

The `pg-pool.connect` spans measure the time spent waiting to acquire a connection from the pool. This can be valuable for identifying connection pool exhaustion or sizing issues. However, in high-throughput scenarios where connections are readily available, these spans may add noise with minimal diagnostic value. Consider using the `requireParentSpan` option or sampling strategies if pool connect spans become excessive.

### PostgreSQL Instrumentation Options

PostgreSQL instrumentation has few options available to choose from. You can set the following:

| Options | Type | Description |
| ------- | ---- | ----------- |
| `enhancedDatabaseReporting` | `boolean` | If true, additional information about query parameters and results will be attached (as `attributes`) to spans representing database operations |
| `requestHook` | `PgInstrumentationExecutionRequestHook` (function) | Function for adding custom span attributes using information about the query being issued and the db to which it's directed |
| `responseHook` | `PgInstrumentationExecutionResponseHook` (function) | Function for adding custom span attributes from db response |
| `connectionHook` | `PgInstrumentationConnectionHook` (function) | Function for adding custom span attributes to `pg.connect` and `pg-pool.connect` spans using information about the db being connected to. Not called when `ignoreConnectSpans` is true |
| `requireParentSpan` | `boolean` | If true, requires a parent span to create new spans (default false) |
| `addSqlCommenterCommentToQueries` | `boolean` | If true, adds [sqlcommenter](https://github.com/open-telemetry/opentelemetry-sqlcommenter) specification compliant comment to queries with tracing context (default false). _NOTE: A comment will not be added to queries that already contain `--` or `/* ... */` in them, even if these are not actually part of comments_ |
| `ignoreConnectSpans` | `boolean` | If true, `pg.connect` and `pg-pool.connect` spans will not be created. Query spans and pool metrics are still recorded (default false) |
| `skipQueryTextSanitization` | `boolean` | If true, the `db.query.text` attribute is recorded as-is instead of being sanitized (default false, i.e. sanitized by default). Does not affect the query sent to the server |
| `queryTextSanitizationHook` | `PgInstrumentationQueryTextSanitizationHook` (function) | Function used to sanitize `db.query.text` unless `skipQueryTextSanitization` is true. Must be synchronous. Defaults to `sanitizeSql` from [`@opentelemetry/sql-common`](../sql-common), applied to non-parameterized queries only. If it throws or returns an empty string or a non-string, `db.query.text` is omitted |
| `enableTraceContextPropagation` | `boolean` | If true, injects the current span's W3C traceparent into the PostgreSQL session via `SET application_name` before each query (default false). _NOTE: this adds a round-trip per query_ |

## Declarative Configuration

**Note: declarative configuration is under development and may change.**

This instrumentation reads the `instrumentation/development` section of a
[declarative configuration](https://opentelemetry.io/docs/specs/otel/configuration/) file.
Properties set in the file take precedence over the same option passed in code.
Options not listed here, including every function-valued option, are in-code only.

Its properties live under `instrumentation/development.js.@opentelemetry/instrumentation-pg`:

| Config property | Type | Instrumentation option |
| --------------- | ---- | ---------------------- |
| `enhanced_database_reporting` | boolean | `enhancedDatabaseReporting` |
| `require_parent_span` | boolean | `requireParentSpan` |
| `add_sql_commenter_comment_to_queries` | boolean | `addSqlCommenterCommentToQueries` |
| `ignore_connect_spans` | boolean | `ignoreConnectSpans` |
| `enable_trace_context_propagation` | boolean | `enableTraceContextPropagation` |
| `skip_query_text_sanitization` | boolean | `skipQueryTextSanitization` |

For example:

```yaml
file_format: "1.1"

instrumentation/development:
  js:
    "@opentelemetry/instrumentation-pg":
      require_parent_span: true
      ignore_connect_spans: true
```

A property with a value of the wrong type is ignored with a warning, leaving the
in-code value in place. A property this instrumentation does not support is also
reported with a warning.

## Semantic Conventions

The `@opentelemetry/instrumentation-pg` versions 0.72.0 and later emit the stable v1.34.0+ semantic conventions.

### Attributes collected

| Attribute             | Short Description                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `db.system.name`      | The database management system (DBMS) product as identified by the client instrumentation. |
| `db.namespace`        | The name of the database, fully qualified within the server address and port.              |
| `db.query.text`       | The database query being executed.                                                         |
| `db.operation.name`   | The name of the operation or command being executed.                                       |
| `server.address`      | Remote hostname or similar.                                                                |
| `server.port`         | Remote port number.                                                                        |
| `error.type`          | Describes a class of error the operation ended with.                                       |

> [!NOTE]
> `db.collection.name` is not collected. The `pg` driver does not expose the table
> name separately, and the OpenTelemetry specification advises against parsing
> `db.query.text` when the database supports queries touching multiple
> collections in non-batch operations, which is the case for PostgreSQL.

### Sanitizing `db.query.text`

> [!IMPORTANT]
> Versions 0.81.0 and later sanitize `db.query.text` for non-parameterized
> queries by default. Earlier versions recorded it verbatim. Queries built by
> string concatenation therefore record `?` in place of their literals, which
> changes the value of an attribute existing dashboards and saved queries may
> match on. Set `skipQueryTextSanitization: true` to record the text verbatim
> again.
>
> Two related values change as well, whatever that option is set to. The status
> message of a failed query holds the error type and code rather than the
> original message, which can quote values from the query or its result. Fixed
> messages of the `pg` client, such as `Query read timeout`, are kept. When taken
> from the query text, the span name and `db.operation.name` hold only the
> leading SQL keyword.

Applications that build SQL by string concatenation put literals into the query
text, and therefore onto the span. For a non-parameterized query, the default
strips those out:

- string, numeric, bit-string and dollar-quoted literals become `?`
- `--` and (nestable) `/* */` comments are removed
- runs of whitespace collapse to a single space
- `$n` parameter placeholders and identifiers, including `"quoted"` ones, are preserved
- the result is truncated at 32768 characters

So `SELECT * FROM users WHERE email = 'a@b.c' -- lookup` is recorded as
`SELECT * FROM users WHERE email = ?`, while
`SELECT * FROM users WHERE id = $1` is recorded unchanged.

The default is not applied to a parameterized query, meaning one made with a
non-empty `values` array. (An empty array, as a wrapper like
`query(text, params = [])` passes, does not count.) The specification
[advises against it](https://opentelemetry.io/docs/specs/semconv/db/database-spans/#sanitization-of-dbquerytext),
because passing values separately signals that sensitive data is not in the text.
That is a convention rather than a guarantee: a literal concatenated into a query
that also has parameters is recorded verbatim. Supply a
`queryTextSanitizationHook` if your application does this.

A `queryTextSanitizationHook` replaces the default and is called for every query
whose span is recording, parameterized or not, unless `skipQueryTextSanitization`
is true. It must be synchronous.

The default is `sanitizeSql` from
[`@opentelemetry/sql-common`](../sql-common) called with no options beyond the
dialect, so a hook can call it directly to change the truncation limit. Because a
hook sees every query, this one also sanitizes parameterized queries, which the
default does not:

```js
const { sanitizeSql } = require('@opentelemetry/sql-common');

new PgInstrumentation({
  queryTextSanitizationHook: query =>
    sanitizeSql(query, { dialect: 'postgresql', maxLength: 4096 }),
});
```

Limits worth knowing:

- Only `db.query.text` is sanitized. The query sent to PostgreSQL is untouched,
  and `requestHook` still receives the original text.
- Double-quoted identifiers are preserved, because in PostgreSQL `"` delimits an
  identifier rather than a string literal. An application that quotes _dynamic_
  identifiers should supply its own `queryTextSanitizationHook`.
- The keywords `TRUE`, `FALSE` and `NULL` are preserved, although the
  specification counts Boolean values among the literals to replace. They reveal
  little on their own, and they are also part of SQL syntax, as in `IS NOT NULL`.
- A malformed query can be sanitized only in part, because its literals have no
  reliable boundaries. For example, `'O'Brien'` is recorded as `?Brien?`.
- `db.postgresql.values` (see `enhancedDatabaseReporting`) and
  `db.postgresql.plan` (the prepared-statement name) are not sanitized.
- If `queryTextSanitizationHook` throws or returns a non-string, `db.query.text`
  is omitted rather than falling back to the raw text, and a warning is logged
  through the API diagnostic logger. An empty result is omitted without one. The
  warning includes the error the hook threw, so a hook whose errors quote the
  query puts that text in the diagnostic log.
- The default assumes `standard_conforming_strings` is on, which has been
  PostgreSQL's default since version 9.1 and cannot be changed from version 19.
  On earlier versions, a session that turns it off can use a backslash to escape
  a quote inside an ordinary string, which the default does not account for and
  can sanitize incorrectly.

Metrics Exported:

- [`db.client.operation.duration`](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/database/database-metrics.md#metric-dbclientoperationduration)
- [`db.client.connection.count`](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/database/database-metrics.md#metric-dbclientconnectioncount)
- [`db.client.connection.max`](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/database/database-metrics.md#metric-dbclientconnectionmax)
- [`db.client.connection.pending_requests`](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/database/database-metrics.md#metric-dbclientconnectionpending_requests)

## Useful links

- For more information on OpenTelemetry, visit: <https://opentelemetry.io/>
- For more about OpenTelemetry JavaScript: <https://github.com/open-telemetry/opentelemetry-js>
- For help or feedback on this project, join us in [GitHub Discussions][discussions-url]

## License

Apache 2.0 - See [LICENSE][license-url] for more information.

[discussions-url]: https://github.com/open-telemetry/opentelemetry-js/discussions
[license-url]: https://github.com/open-telemetry/opentelemetry-js-contrib/blob/main/LICENSE
[license-image]: https://img.shields.io/badge/license-Apache_2.0-green.svg?style=flat
[npm-url]: https://www.npmjs.com/package/@opentelemetry/instrumentation-pg
[npm-img]: https://img.shields.io/npm/v/%40opentelemetry%2Finstrumentation-pg.svg

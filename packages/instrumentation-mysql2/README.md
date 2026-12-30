# OpenTelemetry mysql Instrumentation for Node.js

[![NPM Published Version][npm-img]][npm-url]
[![Apache License][license-image]][license-image]

This module provides automatic instrumentation for the [`mysql2`](https://github.com/sidorares/node-mysql2) module.

If total installation size is not constrained, it is recommended to use the [`@opentelemetry/auto-instrumentations-node`](https://www.npmjs.com/package/@opentelemetry/auto-instrumentations-node) bundle with [@opentelemetry/sdk-node](https://www.npmjs.com/package/@opentelemetry/sdk-node) for the most seamless instrumentation experience.

Compatible with OpenTelemetry JS API and SDK `1.0+`.

## Installation

```bash
npm install --save @opentelemetry/instrumentation-mysql2
```

## Supported Versions

- [`mysql2`](https://www.npmjs.com/package/mysql2) versions `>=1.4.2 <4`

## Usage

OpenTelemetry MySQL2 Instrumentation allows the user to automatically collect trace data and export them to the backend of choice, to give observability to distributed systems when working with [mysql2](https://github.com/sidorares/node-mysql2).

To enable a specific instrumentation, pass it to `registerInstrumentations()`.
This is commonly done via `NodeSDK` for fully setting up all OpenTelemetry SDK components:

```js
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { MySQL2Instrumentation } = require('@opentelemetry/instrumentation-mysql2');

const sdk = new NodeSDK({
  instrumentations: [
    new MySQL2Instrumentation(),
  ],
});
sdk.start();
process.once('beforeExit', async () => { await sdk.shutdown(); });
```

### MySQL2 Instrumentation Options

You can set the following instrumentation options:

| Options                           | Type                                                    | Description                                                                                                                                                                                                                                                                                                                  |
|-----------------------------------|---------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `responseHook`                    | `MySQL2InstrumentationExecutionResponseHook` (function) | Function for adding custom attributes from db response                                                                                                                                                                                                                                                                       |
| `addSqlCommenterCommentToQueries` | `boolean`                                               | If true, adds [sqlcommenter](https://github.com/open-telemetry/opentelemetry-sqlcommenter) specification compliant comment to queries with tracing context (default false). _NOTE: A comment will not be added to queries that already contain `--` or `/* ... */` in them, even if these are not actually part of comments_ |
| `maskStatement`                   | `boolean`                                               | If true, masks the `db.query.text` attribute in spans (default false) with the `maskStatementHook`                                                                                                                                                                                                                           |
| `maskStatementHook`               | `MySQL2InstrumentationQueryMaskingHook` (function)      | Function for masking the `db.query.text` attribute in spans  Default: `return query.replace(/\b\d+\b/g, '?').replace(/(["'])(?:(?=(\\?))\2.)*?\1/g, '?');`                                                                                                                                                                   |


## Declarative Configuration

**Note: declarative configuration is under development and may change.**

This instrumentation reads the `instrumentation/development` section of a
[declarative configuration](https://opentelemetry.io/docs/specs/otel/configuration/) file.
Properties set in the file take precedence over the same option passed in code.
Options not listed here, including every function-valued option, are in-code only.

Its properties live under `instrumentation/development.js.@opentelemetry/instrumentation-mysql2`:

| Config property | Type | Instrumentation option |
| --------------- | ---- | ---------------------- |
| `mask_statement` | boolean | `maskStatement` |
| `add_sql_commenter_comment_to_queries` | boolean | `addSqlCommenterCommentToQueries` |

For example:

```yaml
file_format: "1.1"

instrumentation/development:
  js:
    "@opentelemetry/instrumentation-mysql2":
      mask_statement: true
      add_sql_commenter_comment_to_queries: true
```

A property with a value of the wrong type is ignored with a warning, leaving the
in-code value in place. A property this instrumentation does not support is also
reported with a warning.

## Semantic Conventions

The `@opentelemetry/instrumentation-mysql2` versions 0.66.0 and later emit the stable v1.33.0+ semantic conventions.

| Attribute         | Description                                                                   |
|-------------------|-------------------------------------------------------------------------------|
| `db.system.name`  | The database system. Always `'mysql'`.                                        |
| `db.query.text`   | The database query being executed. Parameter values are not included.         |
| `db.namespace`    | The name of the database, fully qualified within the server address and port. |
| `server.address`  | Remote hostname or similar.                                                   |
| `server.port`     | Remote port number.                                                           |


## Useful links

- For more information on OpenTelemetry, visit: <https://opentelemetry.io/>
- For more about OpenTelemetry JavaScript: <https://github.com/open-telemetry/opentelemetry-js>
- For help or feedback on this project, join us in [GitHub Discussions][discussions-url]

## License

Apache 2.0 - See [LICENSE][license-url] for more information.

[discussions-url]: https://github.com/open-telemetry/opentelemetry-js/discussions
[license-url]: https://github.com/open-telemetry/opentelemetry-js-contrib/blob/main/LICENSE
[license-image]: https://img.shields.io/badge/license-Apache_2.0-green.svg?style=flat
[npm-url]: https://www.npmjs.com/package/@opentelemetry/instrumentation-mysql2
[npm-img]: https://img.shields.io/npm/v/%40opentelemetry%2Finstrumentation-mysql2.svg

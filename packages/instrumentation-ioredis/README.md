# OpenTelemetry ioredis Instrumentation for Node.js

[![NPM Published Version][npm-img]][npm-url]
[![Apache License][license-image]][license-image]

This module provides automatic instrumentation for the [`ioredis`](https://github.com/luin/ioredis) module.

If total installation size is not constrained, it is recommended to use the [`@opentelemetry/auto-instrumentations-node`](https://www.npmjs.com/package/@opentelemetry/auto-instrumentations-node) bundle with [@opentelemetry/sdk-node](https://www.npmjs.com/package/@opentelemetry/sdk-node) for the most seamless instrumentation experience.

Compatible with OpenTelemetry JS API and SDK `1.0+`.

## Installation

```sh
npm install --save @opentelemetry/instrumentation-ioredis
```

### Supported Versions

- [`ioredis`](https://www.npmjs.com/package/ioredis) versions `>=2.0.0 <7`

## Usage

To enable a specific instrumentation, pass it to `registerInstrumentations()`.
This is commonly done via `NodeSDK` for fully setting up all OpenTelemetry SDK components:

```js
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { IORedisInstrumentation } = require('@opentelemetry/instrumentation-ioredis');

const sdk = new NodeSDK({
  instrumentations: [
    new IORedisInstrumentation({
      // see below for available configuration
    }),
  ],
});
sdk.start();
process.once('beforeExit', async () => { await sdk.shutdown(); });
```

### IORedis Instrumentation Options

IORedis instrumentation has few options available to choose from. You can set the following:

| Options                 | Type                                              | Description |
| ----------------------- | ------------------------------------------------- | ----------- |
| `dbStatementSerializer` | `DbStatementSerializer`                           | IORedis instrumentation will serialize db.statement using the specified function. |
| `requestHook`           | `RedisRequestCustomAttributeFunction` (function)  | Function for adding custom attributes on db request. Receives params: `span, { moduleVersion, cmdName, cmdArgs }` |
| `responseHook`          | `RedisResponseCustomAttributeFunction` (function) | Function for adding custom attributes on db response |
| `requireParentSpan`     | `boolean`                                         | Require parent to create ioredis span, default when unset is true |

#### Custom db.statement Serializer

The instrumentation serializes the command into a Span attribute called `db.statement`. The standard serialization format attempts to be as informative
as possible while avoiding the export of potentially sensitive data. The number of serialized arguments depends on the specific command, see the configuration
list in `@opentelemetry/redis-common`.

It is also possible to define a custom serialization function. The function will receive the command name and arguments and must return a string.

Here is a simple example to serialize the command name skipping arguments:

```javascript
const { IORedisInstrumentation } = require('@opentelemetry/instrumentation-ioredis');

const ioredisInstrumentation = new IORedisInstrumentation({
  dbStatementSerializer: function (cmdName, cmdArgs) {
    return cmdName;
  },
});
```

#### Using `requestHook`

Instrumentation user can configure a custom "hook" function which will be called on every request with the relevant span and request information. User can then set custom attributes on the span or run any instrumentation-extension logic per request.

Here is a simple example that adds a span attribute of `ioredis` instrumented version on each request:

```javascript
const { IORedisInstrumentation } = require('@opentelemetry/instrumentation-ioredis');

const ioredisInstrumentation = new IORedisInstrumentation({
requestHook: function (
    span: Span,
    requestInfo: IORedisRequestHookInformation
  ) {
    if (requestInfo.moduleVersion) {
      span.setAttribute(
        'instrumented_library.version',
        requestInfo.moduleVersion
      );
    }
  }
});

```

#### Serializing redis keys

By default, commands that accept only a key are serialized without it, so every
call looks the same:

```text
hgetall [1 other arguments]
ttl [1 other arguments]
```

Set `serializeKeys` to `true` to record the key instead. Segments that identify
a single entity are replaced with `?`, so the key pattern is visible without
`db.query.text` becoming high cardinality:

```javascript
const { IORedisInstrumentation } = require('@opentelemetry/instrumentation-ioredis');

const instrumentation = new IORedisInstrumentation({
  serializeKeys: true,
});
```

| default | `serializeKeys: true` |
| --- | --- |
| `hgetall [1 other arguments]` | `hgetall player:?:stats` |
| `hgetall [1 other arguments]` | `hgetall tournament:leaderboard:sc:daily` |
| `ttl [1 other arguments]` | `ttl auth_revoked:?` |
| `mget [2 other arguments]` | `mget player:?:stats player:?:stats` |
| `set session:42 [1 other arguments]` | `set session:? [1 other arguments]` |

Only commands whose arguments are keys, hash fields, patterns, numbers or fixed
tokens are affected. Commands that accept values, such as `set` and `hset`, keep
their values redacted either way. `eval` is the exception: it already serializes
its script and every argument, and masking only hides identifier shaped
segments, so other values passed to `eval` stay visible.

A segment is masked when it looks like a number, uuid, hex digest, ulid or email
address. Segments that describe a class of keys, such as `queue:high` or
`feature_flags`, are left alone, as is the command name.

Pass `maskStatementHook` to replace the masking rule, or
`statement => statement` to record keys unmasked:

```javascript
const instrumentation = new IORedisInstrumentation({
  serializeKeys: true,
  maskStatementHook: statement => statement.replace(/tenant:[^\s]+/g, 'tenant:?'),
});
```

## Semantic Conventions

The `instrumentation-ioredis` versions 0.68.0 and later emit the stable v1.33.0+ semantic conventions.

Attributes collected:

| Attribute        | Description |
| ---------------- | ----------- |
| `db.system.name` | 'redis'     |
| `db.query.text`  | The database query being executed. |
| `db.operation.name` | The database operation name.    |
| `server.port`    | Remote port number. |
| `server.address` | Remote hostname or similar. |


## Useful links

- For more information on OpenTelemetry, visit: <https://opentelemetry.io/>
- For more about OpenTelemetry JavaScript: <https://github.com/open-telemetry/opentelemetry-js>
- For help or feedback on this project, join us in [GitHub Discussions][discussions-url]

## License

Apache 2.0 - See [LICENSE][license-url] for more information.

[discussions-url]: https://github.com/open-telemetry/opentelemetry-js/discussions
[license-url]: https://github.com/open-telemetry/opentelemetry-js-contrib/blob/main/LICENSE
[license-image]: https://img.shields.io/badge/license-Apache_2.0-green.svg?style=flat
[npm-url]: https://www.npmjs.com/package/@opentelemetry/instrumentation-ioredis
[npm-img]: https://img.shields.io/npm/v/%40opentelemetry%2Finstrumentation-ioredis.svg

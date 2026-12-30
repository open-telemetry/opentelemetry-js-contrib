# OpenTelemetry ibmmq Instrumentation for Node.js

[![NPM Published Version][npm-img]][npm-url]
[![Apache License][license-image]][license-image]

This module provides automatic instrumentation for the [`ibmmq`](https://www.npmjs.com/package/ibmmq) module, the official Node.js client for IBM MQ.

If total installation size is not constrained, it is recommended to use the [`@opentelemetry/auto-instrumentations-node`](https://www.npmjs.com/package/@opentelemetry/auto-instrumentations-node) bundle with [@opentelemetry/sdk-node](https://www.npmjs.com/package/@opentelemetry/sdk-node) for the most seamless instrumentation experience.

Compatible with OpenTelemetry JS API and SDK `1.0+`.

## Installation

```bash
npm install --save @opentelemetry/instrumentation-ibmmq
```

### Supported Versions

- [`ibmmq`](https://www.npmjs.com/package/ibmmq) versions `>=2.1.1 <3` (the first release with the OpenTelemetry hook this instrumentation relies on)

## Usage

OpenTelemetry ibmmq Instrumentation allows the user to automatically collect trace data and export them to the backend of choice, to give observability to distributed systems when working with [`ibmmq`](https://github.com/ibm-messaging/mq-mqi-nodejs).

To enable a specific instrumentation, pass it to `registerInstrumentations()`.
This is commonly done via `NodeSDK` for fully setting up all OpenTelemetry SDK components:

```js
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { IbmMqInstrumentation } = require('@opentelemetry/instrumentation-ibmmq');

const sdk = new NodeSDK({
  instrumentations: [
    new IbmMqInstrumentation({
      // emitQueueManagerId: true,
    }),
  ],
});
sdk.start();
process.once('beforeExit', async () => { await sdk.shutdown(); });
```

This instrumentation supports zero-code setup via `--require @opentelemetry/auto-instrumentations-node/register` (or `--import` for ESM). That entry point has no per-instrumentation configuration hook, so `emitQueueManagerId` also falls back to an environment variable - see [Queue Manager Identifier (QMID)](#queue-manager-identifier-qmid) below.

### ibmmq Instrumentation Options

| Option                | Type      | Default                                                              | Description                                                              |
| ---------------------- | --------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `emitQueueManagerId`  | `boolean` | `process.env.OTEL_INSTRUMENTATION_IBMMQ_EMIT_QUEUE_MANAGER_ID === 'true'` | Stamp the IBM MQ Queue Manager Identifier (QMID) onto every span. See below. |

### Propagation

`ibmmq`'s own `lib/mqiotel.js` injects `traceparent`/`tracestate` message properties on publish; this instrumentation does not duplicate that.

On the consuming side, the two `ibmmq` verbs that read a message differ in how (and when) IBM's hook runs relative to this instrumentation's own span:

- On the synchronous `GetSync` path, IBM's hook runs while this instrumentation's `receive` span is current, so it adds a link from that span to the message's inbound context.
- On the asynchronous `Get` path, IBM's hook runs inside `ibmmq`'s own delivery callback, before this instrumentation's `process` span exists, so it can only link whichever span happens to be active at that point, never the `process` span. This instrumentation instead reads the inbound `traceparent`/`tracestate` itself, from the same message handle or from the inline RFH2 header, and uses the producer's context both as the `process` span's parent and as a span link.

`ibmmq` always writes `traceparent`/`tracestate` in the W3C Trace Context format, so they are read with the W3C propagator directly, not with the global propagator registered by the application.

The OpenTelemetry messaging semantic conventions treat links as the default correlation mechanism between a producer and a consumer, but explicitly permit using the message's creation context as the parent of a single-message process span. The asynchronous path does both: the parent keeps the consumer in the producer's trace, and the link keeps the producer reachable from the span.

Known gap: if the application sets `OtelOpts.RemoveRFH2` on the `MQGMO` it passes to `Get`, `ibmmq` strips the RFH2 header from the message buffer, and resets the `MQMD` format, before it calls the delivery callback. When the trace context travels in that header there is then nothing left to read, so the `process` span is created without a parent or a link. Trace context carried in a message handle is not affected by this option.

Setting `MQIJS_NOOTEL=1` disables `ibmmq`'s own OpenTelemetry hook entirely, including the producer-side property injection this instrumentation relies on; there is no reason to set it when using this instrumentation.

## Semantic Conventions

This package uses `messaging.system` (with the value `ibm.mq`), `messaging.destination.name`, `messaging.operation.name`, `messaging.operation.type` and `error.type` from the [OpenTelemetry Semantic Conventions](https://github.com/open-telemetry/semantic-conventions), plus the `ibm.mq.queue_manager.id` and `ibm.mq.browse` attributes described below, which are not yet part of them.

### Spans Emitted

This instrumentation creates spans for the following `ibmmq` operations:

| Operation                               | Span name         | Span kind  |
| --------------------------------------- | ----------------- | ---------- |
| `Put` / `PutSync` / `Put1` / `Put1Sync` | `send <queue>`    | `PRODUCER` |
| `GetSync`                               | `receive <queue>` | `CLIENT`   |
| `Get` (per delivered message)           | `process <queue>` | `CONSUMER` |

`Conn` / `Connx` / `ConnSync` / `ConnxSync` do not produce a span; they only record connection metadata used by the QMID lookup below.

### Errors

When an operation fails, the span status is set to `ERROR` and `error.type` is set to the name of the IBM MQ reason code of the `MQError`, for example `MQRC_Q_FULL`, `MQRC_NOT_AUTHORIZED` or `MQRC_CONNECTION_BROKEN`. Any other error, for example one thrown by the application's `Get` callback, is reported with its class name, or `_OTHER` when it is not an object.

`MQRC_NO_MSG_AVAILABLE` is not an error: a get that times out on an idle queue leaves the span status unset and sets no `error.type`.

### Browse

`ibm.mq.browse` is set to `true` on the `receive` span of a `GetSync` whose `MQGMO` uses `MQGMO_BROWSE_FIRST`, `MQGMO_BROWSE_NEXT` or `MQGMO_BROWSE_MSG_UNDER_CURSOR`, which read a message without removing it from the queue. It is not set otherwise.

### Queue Manager Identifier (QMID)

IBM MQ's `MQCA_Q_MGR_IDENTIFIER` identifies a queue manager unambiguously, unlike its name, which can collide across hosts. When `emitQueueManagerId` is enabled, this instrumentation reads it once per connection (never per message) and stamps it as `ibm.mq.queue_manager.id` on every send/receive/process span for that connection. It is the queue manager the client is connected to. The value is opaque: it is reported as the client returns it, with trailing padding removed, and is never parsed or validated.

This attribute is not yet part of `@opentelemetry/semantic-conventions` and costs one extra network round trip per connection, so it is disabled by default. Enable it either through the constructor option above, or, when running with `--require @opentelemetry/auto-instrumentations-node/register`, through:

```bash
OTEL_INSTRUMENTATION_IBMMQ_EMIT_QUEUE_MANAGER_ID=true
```

## Testing

This package has no test-all-versions (`.tav.yml`) setup and no integration test against the real `ibmmq` package. `ibmmq` is a native N-API addon whose `postinstall` downloads the IBM MQ redistributable C client from `public.dhe.ibm.com`, which is not acceptable as a transitive `npm install` side effect of this monorepo. Instead, `test/ibmmq.test.ts` drives a small hand-built stand-in for the module's exports directly - it never `require`s the real `ibmmq`. Please do not "fix" this by adding `ibmmq` back as a dependency; the fake-module approach is deliberate.

## Useful links

- For more information on OpenTelemetry, visit: <https://opentelemetry.io/>
- For more about OpenTelemetry JavaScript: <https://github.com/open-telemetry/opentelemetry-js>
- For help or feedback on this project, join us in [GitHub Discussions][discussions-url]

## License

Apache 2.0 - See [LICENSE][license-url] for more information.

[discussions-url]: https://github.com/open-telemetry/opentelemetry-js/discussions
[license-url]: https://github.com/open-telemetry/opentelemetry-js-contrib/blob/main/LICENSE
[license-image]: https://img.shields.io/badge/license-Apache_2.0-green.svg?style=flat
[npm-url]: https://www.npmjs.com/package/@opentelemetry/instrumentation-ibmmq
[npm-img]: https://badge.fury.io/js/%40opentelemetry%2Finstrumentation-ibmmq.svg

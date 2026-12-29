/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { context, diag, trace, DiagLogLevel, Span } from '@opentelemetry/api';
import { RPCMetadata, RPCType, setRPCMetadata } from '@opentelemetry/core';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';

import { RestifyInstrumentation } from '../src';
import * as types from '../src/internal-types';
import { RestifyRequestInfo } from '../src/types';
const plugin = new RestifyInstrumentation();

import * as semver from 'semver';
import * as assert from 'assert';
import * as http from 'http';
import { AddressInfo } from 'net';

import * as restify from 'restify';
const LIB_VERSION = require('restify/package.json').version;

const assertIsVersion = (str: any) => {
  assert.strictEqual(typeof str, 'string');
  assert(/^[0-9]+\.[0-9]+\.[0-9]+$/.test(str));
};

const httpRequest = {
  get: (options: http.ClientRequestArgs | string) => {
    return new Promise((resolve, reject) => {
      return http.get(options, resp => {
        let data = '';
        resp.on('data', chunk => {
          data += chunk;
        });
        resp.on('end', () => {
          resolve(data);
        });
        resp.on('error', err => {
          reject(err);
        });
      });
    });
  },
};
const noop = (value: unknown) => {};
const defer = (): {
  promise: Promise<unknown>;
  resolve: Function;
  reject: Function;
} => {
  let resolve = noop;
  let reject = noop;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

class AppError extends Error {
  toJSON() {
    return { message: this.message };
  }
}

const useHandler: restify.RequestHandler = (req, res, next) => {
  // only run if route was found
  next();
};
const getHandler: restify.RequestHandler = (req, res, next) => {
  res.send({ route: req?.params?.param });
};
const throwError: restify.RequestHandler = (req, res, next) => {
  throw new AppError('NOK');
};
const returnError: restify.RequestHandler = (req, res, next) => {
  next(new AppError('NOK'));
};

const createServer = async (setupRoutes?: Function) => {
  const server = restify.createServer();

  if (typeof setupRoutes === 'function') {
    setupRoutes(server);
  } else {
    // to force an anonymous fn for testing
    server.pre((res: any, req: any, next: any) => {
      // run before routing
      next();
    });

    server.use(useHandler);
    server.get('/route/:param', getHandler);
    server.get('/throwing', throwError);
    server.get('/erroring', returnError);
  }

  await new Promise<void>(resolve => server.listen(0, resolve));
  return server;
};

describe('Restify Instrumentation', () => {
  const memoryExporter = new InMemorySpanExporter();
  const spanProcessor = new SimpleSpanProcessor({ exporter: memoryExporter });
  const provider = new TracerProvider({
    spanProcessors: [spanProcessor],
  });
  plugin.setTracerProvider(provider);
  const tracer = provider.getTracer('default');
  let contextManager: AsyncLocalStorageContextManager;
  let server: restify.Server;
  let port: number;

  before(() => {
    plugin.enable();
  });

  after(() => {
    plugin.disable();
  });

  beforeEach(async () => {
    contextManager = new AsyncLocalStorageContextManager();
    context.setGlobalContextManager(contextManager.enable());

    server = await createServer();
    port = (server.address() as AddressInfo).port;
    assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);
  });

  afterEach(() => {
    memoryExporter.reset();
    context.disable();
    server.close();
  });

  describe('Instrumenting core middleware calls', () => {
    it('should create a span for each handler', async () => {
      const rootSpan = tracer.startSpan('clientSpan');

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}/route/foo`);
          rootSpan.end();
          assert.strictEqual(memoryExporter.getFinishedSpans().length, 4);

          {
            // span from pre
            const span = memoryExporter.getFinishedSpans()[0];
            assert.notStrictEqual(span, undefined);
            assert.strictEqual(span.attributes['http.route'], undefined);
            assert.strictEqual(span.attributes['restify.method'], 'pre');
            assert.strictEqual(span.attributes['restify.type'], 'middleware');
            assert.strictEqual(span.attributes['restify.name'], undefined);
            assertIsVersion(span.attributes['restify.version']);
          }
          {
            // span from use
            const span = memoryExporter.getFinishedSpans()[1];
            assert.notStrictEqual(span, undefined);
            assert.strictEqual(span.attributes['http.route'], '/route/:param');
            assert.strictEqual(span.attributes['restify.method'], 'use');
            assert.strictEqual(span.attributes['restify.type'], 'middleware');
            assert.strictEqual(span.attributes['restify.name'], 'useHandler');
            assertIsVersion(span.attributes['restify.version']);
          }
          {
            // span from get
            const span = memoryExporter.getFinishedSpans()[2];
            assert.notStrictEqual(span, undefined);
            assert.strictEqual(span.attributes['http.route'], '/route/:param');
            assert.strictEqual(span.attributes['restify.method'], 'get');
            assert.strictEqual(
              span.attributes['restify.type'],
              'request_handler'
            );
            assert.strictEqual(span.attributes['restify.name'], 'getHandler');
            assertIsVersion(span.attributes['restify.version']);
          }
        }
      );
    });

    it('should lack `http.route` but still have `restify.version` if route was 404', async () => {
      const rootSpan = tracer.startSpan('rootSpan');

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          const res = await httpRequest.get(
            `http://localhost:${port}/not-found`
          );
          rootSpan.end();
          assert.strictEqual(memoryExporter.getFinishedSpans().length, 2);

          {
            // span from pre
            const span = memoryExporter.getFinishedSpans()[0];
            assert.notStrictEqual(span, undefined);
            assert.strictEqual(span.attributes['http.route'], undefined);
            assert.strictEqual(span.attributes['restify.method'], 'pre');
            assert.strictEqual(span.attributes['restify.type'], 'middleware');
            assert.strictEqual(span.attributes['restify.name'], undefined);
            assertIsVersion(span.attributes['restify.version']);
          }
          assert.strictEqual(
            res,
            '{"code":"ResourceNotFound","message":"/not-found does not exist"}'
          );
        }
      );
    });

    it('should create a span for an endpoint that called done(error)', async () => {
      const rootSpan = tracer.startSpan('clientSpan');

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          const result = await httpRequest.get(
            `http://localhost:${port}/erroring`
          );
          rootSpan.end();
          assert.strictEqual(memoryExporter.getFinishedSpans().length, 4);

          if (semver.satisfies(LIB_VERSION, '>=8.2.0')) {
            // Error handling changed slightly in v8.2.0 (https://github.com/restify/node-restify/pull/1757).
            assert.deepEqual(
              result,
              '{"code":"Internal","message":"Error: NOK"}'
            );
          } else if (semver.satisfies(LIB_VERSION, '>=7 <8.2.0')) {
            assert.deepEqual(
              result,
              '{"code":"Internal","message":"caused by Error: NOK"}'
            );
          } else {
            assert.deepEqual(result, '{"message":"NOK"}');
          }

          {
            // span from pre
            const span = memoryExporter.getFinishedSpans()[0];
            assert.notStrictEqual(span, undefined);
            assert.strictEqual(span.attributes['http.route'], undefined);
            assert.strictEqual(span.attributes['restify.method'], 'pre');
            assert.strictEqual(span.attributes['restify.type'], 'middleware');
            assert.strictEqual(span.attributes['restify.name'], undefined);
            assertIsVersion(span.attributes['restify.version']);
          }
          {
            // span from use
            const span = memoryExporter.getFinishedSpans()[1];
            assert.notStrictEqual(span, undefined);
            assert.strictEqual(span.attributes['http.route'], '/erroring');
            assert.strictEqual(span.attributes['restify.method'], 'use');
            assert.strictEqual(span.attributes['restify.type'], 'middleware');
            assert.strictEqual(span.attributes['restify.name'], 'useHandler');
            assertIsVersion(span.attributes['restify.version']);
          }
          {
            // span from get
            const span = memoryExporter.getFinishedSpans()[2];
            assert.notStrictEqual(span, undefined);
            assert.strictEqual(span.attributes['http.route'], '/erroring');
            assert.strictEqual(span.attributes['restify.method'], 'get');
            assert.strictEqual(
              span.attributes['restify.type'],
              'request_handler'
            );
            assert.strictEqual(span.attributes['restify.name'], 'returnError');
            assertIsVersion(span.attributes['restify.version']);
          }
        }
      );
    });

    it('should update rpcMetadata.route', async () => {
      const httpSpan: types.InstrumentationSpan = tracer.startSpan('HTTP GET');
      const rpcMetadata: RPCMetadata = {
        type: RPCType.HTTP,
        span: httpSpan,
      };

      const testLocalServer = await createServer((server: restify.Server) => {
        server.pre((req, res, next) => {
          // to simulate HTTP instrumentation
          context.with(
            setRPCMetadata(
              trace.setSpan(context.active(), httpSpan),
              rpcMetadata
            ),
            next
          );
        });
        server.get('/route/:param', getHandler);
      });
      const testLocalPort = testLocalServer.address().port;

      try {
        const res = await httpRequest.get(
          `http://localhost:${testLocalPort}/route/hello`
        );
        httpSpan.end();
        assert.strictEqual(memoryExporter.getFinishedSpans().length, 3);
        assert.strictEqual(rpcMetadata.route, '/route/:param');
        assert.strictEqual(res, '{"route":"hello"}');
      } finally {
        testLocalServer.close();
      }
    });

    it('should work with verbose API', async () => {
      const testLocalServer = await createServer((server: restify.Server) => {
        server.get(
          {
            path: '/route/:param',
          },
          getHandler
        );
      });
      const testLocalPort = testLocalServer.address().port;

      try {
        const res = await httpRequest.get(
          `http://localhost:${testLocalPort}/route/hello`
        );
        assert.strictEqual(memoryExporter.getFinishedSpans().length, 1);
        {
          // span from get
          const span = memoryExporter.getFinishedSpans()[0];
          assert.notStrictEqual(span, undefined);
          assert.strictEqual(span.attributes['http.route'], '/route/:param');
          assert.strictEqual(span.attributes['restify.method'], 'get');
          assert.strictEqual(
            span.attributes['restify.type'],
            'request_handler'
          );
          assert.strictEqual(span.attributes['restify.name'], 'getHandler');
          assertIsVersion(span.attributes['restify.version']);
        }
        assert.strictEqual(res, '{"route":"hello"}');
      } finally {
        testLocalServer.close();
      }
    });

    it('should record events until a delayed next() call', async () => {
      let recordingAfterNext: boolean | undefined;
      const testLocalServer = await createServer((server: restify.Server) => {
        server.get('/delayed', (req, res, next) => {
          const span = trace.getActiveSpan();
          setImmediate(() => {
            span?.addEvent('work done');
            res.send('ok');
            next();
            recordingAfterNext = span?.isRecording();
          });
        });
      });

      try {
        const port = testLocalServer.address().port;
        await httpRequest.get(`http://localhost:${port}/delayed`);

        assert.strictEqual(recordingAfterNext, false);
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1);
        assert.deepStrictEqual(
          spans[0].events.map(event => event.name),
          ['work done']
        );
      } finally {
        testLocalServer.close();
      }
    });

    it('should end the span when a delayed response finishes without next()', async () => {
      const testLocalServer = await createServer((server: restify.Server) => {
        server.get('/no-next', (req, res, _next) => {
          setImmediate(() => {
            trace.getActiveSpan()?.addEvent('sending response');
            res.send('ok');
          });
        });
      });

      try {
        const port = testLocalServer.address().port;
        await httpRequest.get(`http://localhost:${port}/no-next`);

        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 1);
        assert.strictEqual(spans[0].events[0]?.name, 'sending response');
      } finally {
        testLocalServer.close();
      }
    });

    it('should work with async handlers', async () => {
      const { promise: work, resolve: resolveWork } = defer();
      const { promise: started, resolve: resolveStarted } = defer();
      // status to assert the correctness of the test
      let status = 'uninit';
      const asyncHandler: restify.RequestHandler = async (req, res, next) => {
        status = 'started';
        resolveStarted();
        await work;
        status = 'done';
        return getHandler(req, res, next);
      };
      const testLocalServer = await createServer((server: restify.Server) => {
        server.get('/route/:param', asyncHandler);
      });
      const testLocalPort = testLocalServer.address().port;

      try {
        const requestPromise = httpRequest
          .get(`http://localhost:${testLocalPort}/route/hello`)
          .then(res => {
            // assert request results
            assert.strictEqual(res, '{"route":"hello"}');
          });

        // assert pre request state
        assert.strictEqual(status, 'uninit');
        await started;

        // assert started state
        assert.strictEqual(status, 'started');
        assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);

        resolveWork();
        await requestPromise;

        // assert done state
        assert.strictEqual(status, 'done');
        assert.strictEqual(memoryExporter.getFinishedSpans().length, 1);
        {
          // span from get
          const span = memoryExporter.getFinishedSpans()[0];
          assert.notStrictEqual(span, undefined);
          assert.strictEqual(span.attributes['http.route'], '/route/:param');
          assert.strictEqual(span.attributes['restify.method'], 'get');
          assert.strictEqual(
            span.attributes['restify.type'],
            'request_handler'
          );
          assert.strictEqual(span.attributes['restify.name'], 'asyncHandler');
          assertIsVersion(span.attributes['restify.version']);
        }
      } finally {
        testLocalServer.close();
      }
    });

    it('should work with promise-returning handlers', async () => {
      const { promise: work, resolve: resolveWork } = defer();
      const { promise: started, resolve: resolveStarted } = defer();
      // status to assert the correctness of the test
      let status = 'uninit';
      const promiseReturningHandler: restify.RequestHandler = (
        req,
        res,
        next
      ) => {
        status = 'started';
        resolveStarted();
        return work.then(() => {
          status = 'done';
          return getHandler(req, res, next);
        });
      };
      const testLocalServer = await createServer((server: restify.Server) => {
        server.get('/route/:param', promiseReturningHandler);
      });
      const testLocalPort = testLocalServer.address().port;

      try {
        const requestPromise = httpRequest
          .get(`http://localhost:${testLocalPort}/route/hello`)
          .then(res => {
            // assert request results
            assert.strictEqual(res, '{"route":"hello"}');
          });

        // assert pre request state
        assert.strictEqual(status, 'uninit');
        await started;

        // assert started state
        assert.strictEqual(status, 'started');
        assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);

        resolveWork();
        await requestPromise;

        // assert done state
        assert.strictEqual(status, 'done');
        assert.strictEqual(memoryExporter.getFinishedSpans().length, 1);
        {
          // span from get
          const span = memoryExporter.getFinishedSpans()[0];
          assert.notStrictEqual(span, undefined);
          assert.strictEqual(span.attributes['http.route'], '/route/:param');
          assert.strictEqual(span.attributes['restify.method'], 'get');
          assert.strictEqual(
            span.attributes['restify.type'],
            'request_handler'
          );
          assert.strictEqual(
            span.attributes['restify.name'],
            'promiseReturningHandler'
          );
          assertIsVersion(span.attributes['restify.version']);
        }
      } finally {
        testLocalServer.close();
      }
    });

    it('should not emit diag errors about ended spans', async () => {
      const diagMessages: any[][] = [];
      diag.setLogger(
        {
          verbose() {},
          debug() {},
          info() {},
          warn(...args: any[]) {
            diagMessages.push(args);
          },
          error(...args: any[]) {
            diagMessages.push(args);
          },
        },
        DiagLogLevel.WARN
      );

      const supportsAsyncHandlers = semver.satisfies(LIB_VERSION, '>=9');
      const asyncHandler: restify.RequestHandler = async (req, res) => {
        res.send({ route: req?.params?.param });
      };
      const asyncThrower: restify.RequestHandler = async () => {
        throw new AppError('NOK');
      };
      const testLocalServer = await createServer((server: restify.Server) => {
        server.use(useHandler);
        server.get('/route/:param', getHandler);
        server.get('/erroring', returnError);
        server.get('/async', asyncHandler);
        if (supportsAsyncHandlers) {
          server.get('/async-error', asyncThrower);
        }
      });
      const testLocalPort = testLocalServer.address().port;

      try {
        await httpRequest.get(`http://localhost:${testLocalPort}/route/foo`);
        await httpRequest.get(`http://localhost:${testLocalPort}/erroring`);
        await httpRequest.get(`http://localhost:${testLocalPort}/async`);
        if (supportsAsyncHandlers) {
          await httpRequest.get(
            `http://localhost:${testLocalPort}/async-error`
          );
        }
        assert.strictEqual(
          diagMessages.length,
          0,
          `unexpected diag messages: ${JSON.stringify(diagMessages)}`
        );
        // 2 spans per request: middleware 'use' + request handler
        assert.strictEqual(
          memoryExporter.getFinishedSpans().length,
          supportsAsyncHandlers ? 8 : 6
        );
      } finally {
        diag.disable();
        testLocalServer.close();
      }
    });

    it('should record a sync throw only while the span is open', async () => {
      const diagMessages: any[][] = [];
      diag.setLogger(
        {
          verbose() {},
          debug() {},
          info() {},
          warn(...args: any[]) {
            diagMessages.push(args);
          },
          error(...args: any[]) {
            diagMessages.push(args);
          },
        },
        DiagLogLevel.WARN
      );

      const nextThenThrow: restify.RequestHandler = (req, res, next) => {
        res.send(200);
        next();
        throw new AppError('NOK');
      };
      const testLocalServer = restify.createServer({
        handleUncaughtExceptions: true,
      });
      testLocalServer.on('uncaughtException', (req, res) => {
        if (!res.headersSent) res.send(500);
      });
      testLocalServer.get('/throwing', throwError);
      testLocalServer.get('/next-then-throw', nextThenThrow);
      await new Promise<void>(resolve => testLocalServer.listen(0, resolve));
      const testLocalPort = testLocalServer.address().port;

      try {
        await httpRequest.get(`http://localhost:${testLocalPort}/throwing`);
        await httpRequest.get(
          `http://localhost:${testLocalPort}/next-then-throw`
        );
        const exceptions = memoryExporter
          .getFinishedSpans()
          .map(span => [
            span.attributes['restify.name'],
            span.events.filter(e => e.name === 'exception').length,
          ]);
        assert.deepStrictEqual(exceptions, [
          ['throwError', 1],
          ['nextThenThrow', 0],
        ]);
        assert.strictEqual(
          diagMessages.length,
          0,
          `unexpected diag messages: ${JSON.stringify(diagMessages)}`
        );
      } finally {
        diag.disable();
        testLocalServer.close();
      }
    });

    it('should create spans even if there is no parent', async () => {
      const res = await httpRequest.get(`http://localhost:${port}/route/bar`);
      assert.strictEqual(memoryExporter.getFinishedSpans().length, 3);
      assert.strictEqual(res, '{"route":"bar"}');
    });

    describe('using requestHook in config', () => {
      it('calls requestHook provided function when set in config', async () => {
        const requestHook = (span: Span, info: RestifyRequestInfo) => {
          span.setAttribute('my.http.method', info.request.method);
          span.setAttribute('restify.layer', info.layerType);
        };

        plugin.setConfig({
          ...plugin.getConfig(),
          requestHook,
        });

        const rootSpan = tracer.startSpan('clientSpan');

        await context.with(
          trace.setSpan(context.active(), rootSpan),
          async () => {
            await httpRequest.get(`http://localhost:${port}/route/foo`);
            rootSpan.end();
            assert.strictEqual(memoryExporter.getFinishedSpans().length, 4);

            {
              // span from get
              const span = memoryExporter.getFinishedSpans()[2];
              assert.notStrictEqual(span, undefined);
              assert.strictEqual(span.attributes['my.http.method'], 'GET');
              assert.strictEqual(
                span.attributes['restify.layer'],
                'request_handler'
              );
            }
          }
        );
      });

      it('does not propagate an error from a requestHook that throws exception', async () => {
        const requestHook = (span: Span, info: RestifyRequestInfo) => {
          span.setAttribute('my.http.method', info.request.method);

          throw Error('error thrown in requestHook');
        };

        plugin.setConfig({
          ...plugin.getConfig(),
          requestHook,
        });

        const rootSpan = tracer.startSpan('clientSpan');

        await context.with(
          trace.setSpan(context.active(), rootSpan),
          async () => {
            await httpRequest.get(`http://localhost:${port}/route/foo`);
            rootSpan.end();
            assert.strictEqual(memoryExporter.getFinishedSpans().length, 4);

            {
              // span from get
              const span = memoryExporter.getFinishedSpans()[2];
              assert.notStrictEqual(span, undefined);
              assert.strictEqual(span.attributes['my.http.method'], 'GET');
            }
          }
        );
      });
    });
  });

  describe('Disabling restify instrumentation', () => {
    it('should not create new spans', async () => {
      plugin.disable();
      const rootSpan = tracer.startSpan('rootSpan');

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          assert.strictEqual(
            await httpRequest.get(`http://localhost:${port}/route/foo`),
            '{"route":"foo"}'
          );
          rootSpan.end();
          assert.strictEqual(memoryExporter.getFinishedSpans().length, 1);
          assert.notStrictEqual(
            memoryExporter.getFinishedSpans()[0],
            undefined
          );
        }
      );
    });
  });
});

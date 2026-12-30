/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Middleware, ParameterizedContext, DefaultState } from 'koa';
import type { RouterParamContext } from '@koa/router';
import * as KoaRouter from '@koa/router';
import { context, trace, Span } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import * as testUtils from '@opentelemetry/contrib-test-utils';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import {
  ATTR_HTTP_ROUTE,
  ATTR_EXCEPTION_MESSAGE,
} from '@opentelemetry/semantic-conventions';

type KoaContext = ParameterizedContext<DefaultState, RouterParamContext>;
type KoaMiddleware = Middleware<DefaultState, KoaContext>;

import { KoaInstrumentation } from '../src';
const plugin = new KoaInstrumentation();

import * as assert from 'assert';
import * as koa from 'koa';
import * as http from 'http';
import * as sinon from 'sinon';
import * as semver from 'semver';
import { AddressInfo } from 'net';
import { KoaLayerType, KoaRequestInfo } from '../src/types';
import { AttributeNames } from '../src/enums/AttributeNames';
import { RPCMetadata, RPCType, setRPCMetadata } from '@opentelemetry/core';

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

const LIB_VERSION = require('@koa/router/package.json').version;
const NODE_VERSION = process.version;
const isrouterCompat =
  semver.lt(LIB_VERSION, '13.0.0') ||
  (semver.gte(LIB_VERSION, '13.0.0') && semver.gte(NODE_VERSION, '18.0.0'));

describe('Koa Instrumentation', function () {
  const memoryExporter = new InMemorySpanExporter();
  const spanProcessor = new SimpleSpanProcessor({ exporter: memoryExporter });
  const provider = new TracerProvider({
    spanProcessors: [spanProcessor],
  });
  plugin.setTracerProvider(provider);
  const tracer = provider.getTracer('default');
  let contextManager: AsyncLocalStorageContextManager;
  let app: koa;
  let server: http.Server;
  let port: number;

  before(function () {
    plugin.enable();
  });

  after(() => {
    plugin.disable();
  });

  beforeEach(async () => {
    contextManager = new AsyncLocalStorageContextManager();
    context.setGlobalContextManager(contextManager.enable());

    app = new koa();
    server = http.createServer(app.callback());
    await new Promise<void>(resolve => server.listen(0, resolve));
    port = (server.address() as AddressInfo).port;
    assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);
  });

  afterEach(() => {
    memoryExporter.reset();
    context.disable();
    server.close();
  });

  const simpleResponse: () => koa.Middleware = () =>
    async function simpleResponse(ctx, next) {
      ctx.body = 'test';
      await next();
    };

  const customMiddleware: () => koa.Middleware = () =>
    async function customMiddleware(ctx, next) {
      for (let i = 0; i < 1000000; i++) {
        continue;
      }
      await next();
    };

  const spanCreateMiddleware: () => koa.Middleware = () =>
    async function spanCreateMiddleware(ctx, next) {
      const span = tracer.startSpan('foo');
      span.end();
      await next();
    };

  const asyncMiddleware: () => koa.Middleware = () =>
    async function asyncMiddleware(ctx, next) {
      const start = Date.now();
      await next();
      const ms = Date.now() - start;
      ctx.body = `${ctx.method} ${ctx.url} - ${ms}ms`;
    };

  const failingMiddleware: () => koa.Middleware = () =>
    async function failingMiddleware(_ctx, _next) {
      throw new Error('I failed!');
    };

  const generatorMiddleware: () => koa.Middleware = () =>
    function* generatorMiddleware(next) {
      yield next;
    };

  describe('Instrumenting @koa/router calls', function () {
    before(function () {
      if (!isrouterCompat) {
        this.skip();
      }
    });

    it('should create a child span for middlewares (string route)', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      const rpcMetadata: RPCMetadata = { type: RPCType.HTTP, span: rootSpan };
      app.use((ctx, next) =>
        context.with(
          setRPCMetadata(
            trace.setSpan(context.active(), rootSpan),
            rpcMetadata
          ),
          next
        )
      );

      const router = new KoaRouter();
      router.get('/post/:id', ctx => {
        ctx.body = `Post id: ${ctx.params.id}`;
      });

      app.use(router.routes());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}/post/0`);
          rootSpan.end();

          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);
          const requestHandlerSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('router - /post/:id'));
          assert.notStrictEqual(requestHandlerSpan, undefined);

          assert.strictEqual(
            requestHandlerSpan?.attributes[AttributeNames.KOA_TYPE],
            KoaLayerType.ROUTER
          );
          assert.strictEqual(
            requestHandlerSpan?.attributes[AttributeNames.KOA_NAME],
            '/post/:id'
          );

          assert.strictEqual(
            requestHandlerSpan?.attributes[ATTR_HTTP_ROUTE],
            '/post/:id'
          );

          assert.strictEqual(rpcMetadata.route, '/post/:id');
        }
      );
    });

    describe('reused router middleware', () => {
      let handler: KoaRouter.Middleware;
      let metadata: RPCMetadata;
      const requestHook = sinon.spy();

      beforeEach(() => {
        handler = ctx => {
          ctx.body = ctx.params.id;
        };
        plugin.setConfig({ requestHook });
        app.use(async (_ctx, next) => {
          const root = tracer.startSpan('root');
          metadata = { type: RPCType.HTTP, span: root };
          const parent = setRPCMetadata(
            trace.setSpan(context.active(), root),
            metadata
          );
          try {
            await context.with(parent, next);
          } finally {
            root.end();
          }
        });
      });

      afterEach(() => {
        plugin.setConfig({});
        requestHook.resetHistory();
      });

      async function checkRoute(route: string) {
        const path = route.replace(':id', '42');
        const body = await httpRequest.get(`http://localhost:${port}${path}`);
        assert.strictEqual(body, '42');
        assert.strictEqual(metadata.route, route);
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 2);
        const [child, root] = spans;
        assert.strictEqual(root.name, 'root');
        assert.strictEqual(
          child.parentSpanContext?.spanId,
          root.spanContext().spanId
        );
        assert.strictEqual(child.name, `router - ${route}`);
        assert.strictEqual(child.attributes[ATTR_HTTP_ROUTE], route);
        assert.strictEqual(child.attributes[AttributeNames.KOA_NAME], route);
        assert.strictEqual(
          child.attributes[AttributeNames.KOA_TYPE],
          KoaLayerType.ROUTER
        );
        sinon.assert.calledOnce(requestHook);
        assert.strictEqual(
          requestHook.firstCall.args[1].middlewareLayer,
          handler
        );
        requestHook.resetHistory();
        memoryExporter.reset();
      }

      it('traces separate routes using the same handler', async () => {
        const router = new KoaRouter();
        router.get('/post/:id', handler);
        router.get('/archive/:id', handler);
        app.use(router.routes());
        await checkRoute('/post/:id');
        await checkRoute('/archive/:id');
      });

      it('keeps separate paths for an array of routes', async () => {
        const router = new KoaRouter();
        router.get(['/post/:id', '/archive/:id'], handler);
        app.use(router.routes());
        await checkRoute('/post/:id');
        await checkRoute('/archive/:id');
      });

      it('traces a remounted router once', async () => {
        const router = new KoaRouter();
        router.get('/post/:id', handler);
        app.use(router.routes());
        app.use(router.routes());
        await checkRoute('/post/:id');
      });

      it('keeps the original route when nesting a mounted router', async () => {
        const child = new KoaRouter();
        child.get('/post/:id', handler);
        app.use(child.routes());
        const parent = new KoaRouter();
        parent.use('/api', child.routes());
        app.use(parent.routes());
        await checkRoute('/api/post/:id');
        await checkRoute('/post/:id');
      });

      it('uses the updated prefix after remounting', async () => {
        const router = new KoaRouter();
        router.get('/post/:id', handler);
        app.use(router.routes());
        router.prefix('/api');
        app.use(router.routes());
        await checkRoute('/api/post/:id');
      });
    });

    it('should create a child span for middlewares (RegExp route)', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      const rpcMetadata: RPCMetadata = { type: RPCType.HTTP, span: rootSpan };
      app.use((ctx, next) =>
        context.with(
          setRPCMetadata(
            trace.setSpan(context.active(), rootSpan),
            rpcMetadata
          ),
          next
        )
      );

      const router = new KoaRouter();
      router.get(/^\/post/, ctx => {
        ctx.body = 'Post';
      });

      app.use(router.routes());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}/post/0`);
          rootSpan.end();

          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);
          const requestHandlerSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('router - /^\\/post/'));
          assert.notStrictEqual(requestHandlerSpan, undefined);

          assert.strictEqual(
            requestHandlerSpan?.attributes[AttributeNames.KOA_TYPE],
            KoaLayerType.ROUTER
          );
          assert.strictEqual(
            requestHandlerSpan?.attributes[AttributeNames.KOA_NAME],
            '/^\\/post/'
          );

          assert.strictEqual(
            requestHandlerSpan?.attributes[ATTR_HTTP_ROUTE],
            '/^\\/post/'
          );

          assert.strictEqual(rpcMetadata.route, '/^\\/post/');
        }
      );
    });

    it('should create a named child span for middlewares', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      const rpcMetadata: RPCMetadata = { type: RPCType.HTTP, span: rootSpan };
      app.use((ctx, next) =>
        context.with(
          setRPCMetadata(
            trace.setSpan(context.active(), rootSpan),
            rpcMetadata
          ),
          next
        )
      );

      const router = new KoaRouter();
      router.get('retrievePost', '/post/:id', ctx => {
        ctx.body = `Post id: ${ctx.params.id}`;
      });

      app.use(router.routes());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}/post/0`);
          rootSpan.end();

          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);
          const requestHandlerSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name === 'retrievePost');
          assert.notStrictEqual(requestHandlerSpan, undefined);

          assert.strictEqual(
            requestHandlerSpan?.attributes[AttributeNames.KOA_TYPE],
            KoaLayerType.ROUTER
          );

          assert.strictEqual(
            requestHandlerSpan?.attributes[ATTR_HTTP_ROUTE],
            '/post/:id'
          );

          assert.strictEqual(rpcMetadata.route, '/post/:id');
        }
      );
    });

    it('should correctly instrument nested routers', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      const rpcMetadata: RPCMetadata = { type: RPCType.HTTP, span: rootSpan };
      app.use((ctx, next) =>
        context.with(
          setRPCMetadata(
            trace.setSpan(context.active(), rootSpan),
            rpcMetadata
          ),
          next
        )
      );

      const router = new KoaRouter();
      const nestedRouter = new KoaRouter();
      nestedRouter.get('/post/:id', ctx => {
        ctx.body = `Post id: ${ctx.params.id}`;
      });

      router.use('/:first', nestedRouter.routes());
      app.use(router.routes());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}/test/post/0`);
          rootSpan.end();

          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);
          const requestHandlerSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('router - /:first/post/:id'));
          assert.notStrictEqual(requestHandlerSpan, undefined);

          assert.strictEqual(
            requestHandlerSpan?.attributes[AttributeNames.KOA_TYPE],
            KoaLayerType.ROUTER
          );

          assert.strictEqual(
            requestHandlerSpan?.attributes[ATTR_HTTP_ROUTE],
            '/:first/post/:id'
          );

          assert.strictEqual(rpcMetadata.route, '/:first/post/:id');
        }
      );
    });

    it('should correctly instrument prefixed routers', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      const rpcMetadata: RPCMetadata = { type: RPCType.HTTP, span: rootSpan };
      app.use((ctx, next) =>
        context.with(
          setRPCMetadata(
            trace.setSpan(context.active(), rootSpan),
            rpcMetadata
          ),
          next
        )
      );

      const router = new KoaRouter();
      router.get('/post/:id', ctx => {
        ctx.body = `Post id: ${ctx.params.id}`;
      });
      router.prefix('/:first');
      app.use(router.routes());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}/test/post/0`);
          rootSpan.end();

          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);
          const requestHandlerSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('router - /:first/post/:id'));
          assert.notStrictEqual(requestHandlerSpan, undefined);

          assert.strictEqual(
            requestHandlerSpan?.attributes[AttributeNames.KOA_TYPE],
            KoaLayerType.ROUTER
          );

          assert.strictEqual(
            requestHandlerSpan?.attributes[ATTR_HTTP_ROUTE],
            '/:first/post/:id'
          );

          assert.strictEqual(rpcMetadata.route, '/:first/post/:id');
        }
      );
    });
  });

  describe('Instrumenting core middleware calls', () => {
    it('should create a child span for middlewares', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      app.use((ctx, next) =>
        context.with(trace.setSpan(context.active(), rootSpan), next)
      );
      app.use(customMiddleware());
      app.use(simpleResponse());
      app.use(spanCreateMiddleware());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}`);
          rootSpan.end();
          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 5);

          assert.notStrictEqual(
            memoryExporter
              .getFinishedSpans()
              .find(span => span.name.includes('customMiddleware')),
            undefined
          );

          const fooParentSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('spanCreateMiddleware'));
          assert.notStrictEqual(fooParentSpan, undefined);

          const fooSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name === 'foo');
          assert.notStrictEqual(fooSpan, undefined);
          assert.strictEqual(
            fooSpan!.parentSpanContext?.spanId,
            fooParentSpan!.spanContext().spanId
          );

          const simpleResponseSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('simpleResponse'));
          assert.notStrictEqual(simpleResponseSpan, undefined);

          const requestHandlerSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('middleware'));
          assert.notStrictEqual(requestHandlerSpan, undefined);

          assert.strictEqual(
            requestHandlerSpan?.attributes[AttributeNames.KOA_TYPE],
            KoaLayerType.MIDDLEWARE
          );
          const exportedRootSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name === 'rootSpan');
          assert.notStrictEqual(exportedRootSpan, undefined);
        }
      );
    });

    it('should use fallback name for anonymous middleware', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      // Sets rootSpan as active context for subsequent middlewares.
      // This middleware itself runs with no parent so it won't get a span.
      app.use((ctx, next) =>
        context.with(trace.setSpan(context.active(), rootSpan), next)
      );
      // Anonymous arrow function (no name inference for function arguments in JS).
      // Runs after context is set, so the instrumentation will have a parent span
      // and will create a span for it with the 'anonymous' fallback name.
      app.use(async (_ctx, next) => {
        await next();
      });
      app.use(simpleResponse());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}`);
          rootSpan.end();

          const anonymousSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name === 'middleware - anonymous');
          assert.notStrictEqual(
            anonymousSpan,
            undefined,
            'Expected a span named "middleware - anonymous" for the anonymous middleware'
          );
          assert.strictEqual(
            anonymousSpan?.attributes[AttributeNames.KOA_NAME],
            'anonymous'
          );
          assert.strictEqual(
            anonymousSpan?.attributes[AttributeNames.KOA_TYPE],
            KoaLayerType.MIDDLEWARE
          );
        }
      );
    });

    it('should not create span if there is no parent span', async () => {
      app.use(customMiddleware());
      app.use(simpleResponse());

      const res = await httpRequest.get(`http://localhost:${port}`);
      assert.strictEqual(memoryExporter.getFinishedSpans().length, 0);
      assert.strictEqual(res, 'test');
    });

    it('should handle async middleware functions', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      app.use((ctx, next) =>
        context.with(trace.setSpan(context.active(), rootSpan), next)
      );
      app.use(asyncMiddleware());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}`);
          rootSpan.end();
          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);

          const requestHandlerSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('asyncMiddleware'));
          assert.notStrictEqual(requestHandlerSpan, undefined);

          assert.strictEqual(
            requestHandlerSpan?.attributes[AttributeNames.KOA_TYPE],
            KoaLayerType.MIDDLEWARE
          );
          const exportedRootSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name === 'rootSpan');
          assert.notStrictEqual(exportedRootSpan, undefined);
        }
      );
    });

    it('should not instrument generator middleware functions', async function () {
      if (typeof (app as any).createAsyncCtxStorageMiddleware !== 'function') {
        this.skip();
      }

      const rootSpan = tracer.startSpan('rootSpan');
      app.use((_ctx, next) =>
        context.with(trace.setSpan(context.active(), rootSpan), next)
      );

      app.use(generatorMiddleware());
      app.use(simpleResponse());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}`);
          rootSpan.end();
          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);

          const simpleResponseSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('simpleResponse'));
          assert.notStrictEqual(simpleResponseSpan, undefined);

          const exportedRootSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name === 'rootSpan');
          assert.notStrictEqual(exportedRootSpan, undefined);
        }
      );
    });

    it('should not instrument the same middleware more than once', async () => {
      const sameAsyncMiddleware = asyncMiddleware();

      const rootSpan = tracer.startSpan('rootSpan');
      app.use((_ctx, next) =>
        context.with(trace.setSpan(context.active(), rootSpan), next)
      );

      app.use(sameAsyncMiddleware);
      app.use(sameAsyncMiddleware);

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}`);
          rootSpan.end();
          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);

          const asyncMiddlewareSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('asyncMiddleware'));
          assert.notStrictEqual(asyncMiddlewareSpan, undefined);

          const exportedRootSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name === 'rootSpan');
          assert.notStrictEqual(exportedRootSpan, undefined);
        }
      );
    });

    it('should propagate exceptions in the middleware while marking the span with an exception', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      app.use((_ctx, next) =>
        context.with(trace.setSpan(context.active(), rootSpan), next)
      );
      app.use(failingMiddleware());
      const res = await httpRequest.get(`http://localhost:${port}`);
      assert.deepStrictEqual(res, 'Internal Server Error');

      rootSpan.end();
      assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);

      const requestHandlerSpan = memoryExporter
        .getFinishedSpans()
        .find(span => span.name.includes('failingMiddleware'));
      assert.notStrictEqual(requestHandlerSpan, undefined);

      assert.strictEqual(
        requestHandlerSpan?.attributes[AttributeNames.KOA_TYPE],
        KoaLayerType.MIDDLEWARE
      );
      const exportedRootSpan = memoryExporter
        .getFinishedSpans()
        .find(span => span.name === 'rootSpan');
      assert.ok(exportedRootSpan);
      const exceptionEvent = requestHandlerSpan.events.find(
        event => event.name === 'exception'
      );
      assert.ok(exceptionEvent, 'There should be an exception event recorded');
      assert.deepStrictEqual(exceptionEvent.name, 'exception');
      assert.deepStrictEqual(
        exceptionEvent.attributes![ATTR_EXCEPTION_MESSAGE],
        'I failed!'
      );
    });
  });

  describe('Using requestHook', function () {
    before(function () {
      if (!isrouterCompat) {
        this.skip();
      }
    });

    it('should ignore requestHook which throws exception', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      const rpcMetadata = { type: RPCType.HTTP, span: rootSpan };
      app.use((ctx, next) =>
        context.with(
          setRPCMetadata(
            trace.setSpan(context.active(), rootSpan),
            rpcMetadata
          ),
          next
        )
      );

      const requestHook = sinon.spy(
        (span: Span, info: KoaRequestInfo<KoaContext, KoaMiddleware>) => {
          span.setAttribute('http.method', info.context.request.method);

          throw Error('error thrown in requestHook');
        }
      );

      plugin.setConfig({
        requestHook,
      });

      const router = new KoaRouter();
      router.get('/post/:id', ctx => {
        ctx.body = `Post id: ${ctx.params.id}`;
      });

      app.use(router.routes());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}/post/0`);
          rootSpan.end();

          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);
          const requestHandlerSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('router - /post/:id'));
          assert.notStrictEqual(requestHandlerSpan, undefined);
          assert.strictEqual(
            requestHandlerSpan?.attributes['http.method'],
            'GET'
          );

          sinon.assert.threw(requestHook);
        }
      );
    });

    it('should call requestHook when set in config', async () => {
      const rootSpan = tracer.startSpan('rootSpan');
      const rpcMetadata = { type: RPCType.HTTP, span: rootSpan };
      app.use((ctx, next) =>
        context.with(
          setRPCMetadata(
            trace.setSpan(context.active(), rootSpan),
            rpcMetadata
          ),
          next
        )
      );

      const requestHook = sinon.spy(
        (span: Span, info: KoaRequestInfo<KoaContext, KoaMiddleware>) => {
          span.setAttribute('http.method', info.context.request.method);
          span.setAttribute('app.env', info.context.app.env);
          span.setAttribute('koa.layer', info.layerType);
        }
      );

      plugin.setConfig({
        requestHook,
      });

      const router = new KoaRouter();
      router.get('/post/:id', ctx => {
        ctx.body = `Post id: ${ctx.params.id}`;
      });

      app.use(router.routes());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}/post/0`);
          rootSpan.end();

          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 2);
          const requestHandlerSpan = memoryExporter
            .getFinishedSpans()
            .find(span => span.name.includes('router - /post/:id'));
          assert.notStrictEqual(requestHandlerSpan, undefined);
          sinon.assert.calledOnce(requestHook);
          assert.strictEqual(
            requestHandlerSpan?.attributes['http.method'],
            'GET'
          );
          assert.strictEqual(
            requestHandlerSpan?.attributes['app.env'],
            'development'
          );
          assert.strictEqual(
            requestHandlerSpan?.attributes['koa.layer'],
            'router'
          );
        }
      );
    });
  });

  describe('Disabling koa instrumentation', () => {
    it('should not create new spans', async () => {
      plugin.disable();
      const rootSpan = tracer.startSpan('rootSpan');
      app.use(customMiddleware());

      await context.with(
        trace.setSpan(context.active(), rootSpan),
        async () => {
          await httpRequest.get(`http://localhost:${port}`);
          rootSpan.end();
          assert.deepStrictEqual(memoryExporter.getFinishedSpans().length, 1);
          assert.notStrictEqual(
            memoryExporter.getFinishedSpans()[0],
            undefined
          );
        }
      );
    });
  });

  const itFn = isrouterCompat ? it : it.skip;
  itFn('should work with ESM usage', async () => {
    await testUtils.runTestFixture({
      cwd: __dirname,
      argv: ['fixtures/use-koa.mjs'],
      env: {
        NODE_OPTIONS:
          '--experimental-loader=@opentelemetry/instrumentation/hook.mjs',
        NODE_NO_WARNINGS: '1',
      },
      checkResult: (err, stdout, stderr) => {
        assert.ifError(err);
      },
      checkCollector: (collector: testUtils.TestCollector) => {
        // use-koa.mjs creates a Koa app with a 'GET /post/:id' endpoint and
        // a `simpleMiddleware`, then makes a single 'GET /post/0' request. We
        // expect to see spans like this:
        //    span 'GET /post/:id'
        //    `- span 'middleware - simpleMiddleware'
        //       `- span 'router - /post/:id'
        const spans = collector.sortedSpans;
        assert.strictEqual(spans[0].name, 'GET');
        assert.strictEqual(spans[0].kind, testUtils.OtlpSpanKind.CLIENT);
        assert.strictEqual(spans[1].name, 'GET /post/:id');
        assert.strictEqual(spans[1].kind, testUtils.OtlpSpanKind.SERVER);
        assert.strictEqual(spans[2].name, 'middleware - simpleMiddleware');
        assert.strictEqual(spans[2].kind, testUtils.OtlpSpanKind.INTERNAL);
        assert.strictEqual(spans[2].parentSpanId, spans[1].spanId);
        assert.strictEqual(spans[3].name, 'router - /post/:id');
        assert.strictEqual(spans[3].kind, testUtils.OtlpSpanKind.INTERNAL);
        assert.strictEqual(spans[3].parentSpanId, spans[2].spanId);
      },
    });
  });
});

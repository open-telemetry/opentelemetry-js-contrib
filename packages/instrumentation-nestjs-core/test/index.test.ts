/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as semver from 'semver';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';

import { context, SpanStatusCode } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as assert from 'assert';
import { NestInstrumentation } from '../src';
import { getRequester, setup, App } from './setup';

import * as util from 'util';

const LIB_VERSION = JSON.parse(
  readFileSync(
    join(dirname(require.resolve('@nestjs/core')), 'package.json'),
    'utf8'
  )
).version;

const instrumentation = new NestInstrumentation();
const memoryExporter = new InMemorySpanExporter();

util.inspect.defaultOptions.depth = 3;
util.inspect.defaultOptions.breakLength = 200;

describe('nestjs-core', () => {
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
  });
  instrumentation.setTracerProvider(provider);
  let contextManager: AsyncLocalStorageContextManager;
  let app: App;
  let request = async (path: string): Promise<unknown> => {
    throw new Error('Not yet initialized.');
  };

  beforeEach(async () => {
    contextManager = new AsyncLocalStorageContextManager();
    context.setGlobalContextManager(contextManager.enable());
    instrumentation.setConfig({});
    instrumentation.enable();

    app = await setup(LIB_VERSION);
    request = getRequester(app);
  });

  afterEach(async () => {
    await app.close();

    memoryExporter.reset();
    context.disable();
    instrumentation.disable();
  });

  it('should capture setup', async () => {
    assertSpans(memoryExporter.getFinishedSpans(), [
      {
        type: 'app_creation',
        service: 'test',
        name: 'Create Nest App',
        module: 'AppModule',
      },
    ]);
  });

  for (const { name, url, response } of [
    { name: 'Users', url: '/users', response: 'Hello, world!\n' },
    { name: 'Guarded', url: '/guarded', response: 'Hello, guarded!\n' },
    {
      name: 'Intercepted',
      url: '/intercepted',
      response: 'HELLO, INTERCEPTED!\n',
    },
  ]) {
    it(`should capture requests to ${url}`, async () => {
      const path = semver.intersects(LIB_VERSION, '<5.0.0') ? '/' : url;
      const instance = `${name}Controller`;
      const callback = `get${name}`;

      assert.strictEqual(await request(url), response);

      assertSpans(memoryExporter.getFinishedSpans(), [
        {
          type: 'app_creation',
          service: 'test',
          name: 'Create Nest App',
          module: 'AppModule',
        },
        {
          type: 'handler',
          service: 'test',
          name: callback,
          callback,
          parentSpanName: `${instance}.${callback}`,
        },
        {
          type: 'request_context',
          service: 'test',
          name: `${instance}.${callback}`,
          method: 'GET',
          url,
          path,
          callback,
          instance,
        },
      ]);
    });
  }

  it('should redact sensitive query string values in url.full', async () => {
    assert.strictEqual(
      await request('/users?sig=secret&X-Amz-Signature=secret&page=2'),
      'Hello, world!\n'
    );

    const requestSpan = memoryExporter
      .getFinishedSpans()
      .find(span => span.attributes['nestjs.type'] === 'request_context');
    assert.ok(requestSpan, 'request_context span is present');
    assert.strictEqual(
      requestSpan.attributes['url.full'],
      '/users?sig=REDACTED&X-Amz-Signature=REDACTED&page=2'
    );
  });

  it('should not overwrite metadata set on the request handler', async () => {
    const path = semver.intersects(LIB_VERSION, '<5.0.0') ? '/' : '/metadata';
    const url = '/metadata';
    const instance = 'MetadataController';
    const callback = 'getMetadata';

    assert.deepStrictEqual(await request('/metadata'), '["path","method"]');

    assertSpans(memoryExporter.getFinishedSpans(), [
      {
        type: 'app_creation',
        service: 'test',
        name: 'Create Nest App',
        module: 'AppModule',
      },
      {
        type: 'handler',
        service: 'test',
        name: callback,
        callback,
        parentSpanName: `${instance}.${callback}`,
      },
      {
        type: 'request_context',
        service: 'test',
        name: `${instance}.${callback}`,
        method: 'GET',
        url,
        path,
        callback,
        instance,
      },
    ]);
  });

  it('should capture errors', async () => {
    const path = semver.intersects(LIB_VERSION, '<5.0.0') ? '/' : '/errors';
    const url = '/errors';
    const instance = 'ErrorController';
    const callback = 'getError';

    assert.strictEqual(
      await request('/errors'),
      '{"statusCode":500,"message":"Internal server error"}'
    );

    assertSpans(memoryExporter.getFinishedSpans(), [
      {
        type: 'app_creation',
        service: 'test',
        name: 'Create Nest App',
        module: 'AppModule',
      },
      {
        type: 'handler',
        service: 'test',
        name: callback,
        callback,
        status: {
          code: SpanStatusCode.ERROR,
          message: 'custom error',
        },
        parentSpanName: `${instance}.${callback}`,
      },
      {
        type: 'request_context',
        service: 'test',
        name: `${instance}.${callback}`,
        method: 'GET',
        url,
        path,
        callback,
        instance,
        status: {
          code: SpanStatusCode.ERROR,
          message: 'custom error',
        },
      },
    ]);
  });
});

const assertSpans = (actualSpans: any[], expectedSpans: any[]) => {
  assert(Array.isArray(actualSpans), 'Expected `actualSpans` to be an array');
  assert(
    Array.isArray(expectedSpans),
    'Expected `expectedSpans` to be an array'
  );
  assert.strictEqual(
    actualSpans.length,
    expectedSpans.length,
    'Expected span count different from actual'
  );

  actualSpans.forEach((span, idx) => {
    const expected = expectedSpans[idx];
    if (expected === null) return;
    try {
      assert.notStrictEqual(span, undefined);
      assert.notStrictEqual(expected, undefined);

      assert.strictEqual(span.attributes.component, '@nestjs/core');
      assert.strictEqual(span.attributes['nestjs.module'], expected.module);

      assert.strictEqual(span.name, expected.name);

      assert.strictEqual(
        span.attributes['http.request.method'],
        expected.method
      );
      assert.strictEqual(span.attributes['url.full'], expected.url);

      assert.strictEqual(span.attributes['http.route'], expected.path);
      assert.strictEqual(span.attributes['nestjs.type'], expected.type);
      assert.strictEqual(span.attributes['nestjs.callback'], expected.callback);
      assert.strictEqual(
        span.attributes['nestjs.controller'],
        expected.instance
      );

      assert.strictEqual(
        span.attributes.component,
        NestInstrumentation.COMPONENT
      );
      assert.strictEqual(span.attributes['nestjs.version'], LIB_VERSION);
      assert.deepEqual(
        span.status,
        expected.status || { code: SpanStatusCode.UNSET }
      );
      if (typeof expected.parentSpanIdx === 'number') {
        assert.strictEqual(
          span.parentSpanContext?.spanId,
          actualSpans[expected.parentSpanIdx].spanContext().spanId
        );
      } else if (typeof expected.parentSpanName === 'string') {
        const parentSpan = actualSpans.find(
          s => s.name === expected.parentSpanName
        );
        assert.notStrictEqual(
          parentSpan,
          undefined,
          `Cannot find span named ${expected.parentSpanName} expected to be the parent of ${span.name}`
        );
        assert.strictEqual(
          span.parentSpanContext?.spanId,
          parentSpan.spanContext().spanId,
          `Expected "${expected.parentSpanName}" to be the parent of "${
            span.name
          }", but found "${
            actualSpans.find(
              s => s.spanContext().spanId === span.parentSpanContext?.spanId
            )?.name
          }"`
        );
      } else if (expected.parentSpan !== null) {
        assert.strictEqual(
          span.parentSpanContext?.spanId,
          expected.parentSpan?.spanContext().spanId
        );
      }
    } catch (e: any) {
      e.message = `At span[${idx}] "${span.name}": ${e.message}`;
      throw e;
    }
  });
};

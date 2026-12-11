/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import { diag, DiagLogLevel } from '@opentelemetry/api';
import { createConfigProvider } from '@opentelemetry/sdk-config';
import { UndiciInstrumentation, UndiciInstrumentationConfig } from '../src';

const OWN_PREFIX =
  'instrumentation/development.js.@opentelemetry/instrumentation-undici';
const GENERAL_PREFIX = 'instrumentation/development.general';

function configProviderFor(
  own: Record<string, unknown>,
  general?: Record<string, unknown>
) {
  return createConfigProvider({
    'instrumentation/development': {
      ...(general ? { general } : {}),
      js: { '@opentelemetry/instrumentation-undici': own },
    },
  });
}

describe('UndiciInstrumentation declarative config', function () {
  let warn: sinon.SinonStub;
  const created: UndiciInstrumentation[] = [];

  function configFrom(
    own: Record<string, unknown>,
    general?: Record<string, unknown>,
    inCode?: UndiciInstrumentationConfig
  ): UndiciInstrumentationConfig {
    const instrumentation = new UndiciInstrumentation(inCode);
    created.push(instrumentation);
    instrumentation.setConfigProvider(configProviderFor(own, general));
    return instrumentation.getConfig();
  }

  beforeEach(function () {
    warn = sinon.stub();
    diag.setLogger(
      {
        verbose: () => {},
        debug: () => {},
        info: () => {},
        warn,
        error: () => {},
      },
      DiagLogLevel.WARN
    );
  });

  afterEach(function () {
    created.forEach(instrumentation => instrumentation.disable());
    created.length = 0;
    diag.disable();
    sinon.restore();
  });

  it('reads supported "js.@opentelemetry/instrumentation-undici.*" config', function () {
    const config = configFrom({ require_parent_for_spans: true });

    assert.strictEqual(config.requireParentforSpans, true);
    sinon.assert.notCalled(warn);
  });

  it('reads captured headers from "general.http.client"', function () {
    const config = configFrom(
      {},
      {
        http: {
          client: {
            request_captured_headers: ['x-req'],
            response_captured_headers: ['x-res'],
          },
        },
      }
    );

    assert.deepStrictEqual(config.headersToSpanAttributes, {
      requestHeaders: ['x-req'],
      responseHeaders: ['x-res'],
    });
    sinon.assert.notCalled(warn);
  });

  it('prefers declarative config over in-code options', function () {
    const config = configFrom(
      { require_parent_for_spans: false },
      {
        http: {
          client: {
            request_captured_headers: ['x-file-req'],
            response_captured_headers: ['x-file-res'],
          },
        },
      },
      {
        requireParentforSpans: true,
        headersToSpanAttributes: {
          requestHeaders: ['x-code-req'],
          responseHeaders: ['x-code-res'],
        },
      }
    );

    assert.strictEqual(config.requireParentforSpans, false);
    assert.deepStrictEqual(config.headersToSpanAttributes, {
      requestHeaders: ['x-file-req'],
      responseHeaders: ['x-file-res'],
    });
  });

  it('merges captured headers with in-code headers', function () {
    const config = configFrom(
      {},
      { http: { client: { request_captured_headers: ['x-file-req'] } } },
      { headersToSpanAttributes: { responseHeaders: ['x-code-res'] } }
    );

    assert.deepStrictEqual(config.headersToSpanAttributes, {
      requestHeaders: ['x-file-req'],
      responseHeaders: ['x-code-res'],
    });
  });

  it('leaves unset fields and hooks at their constructor value', function () {
    const requestHook = () => {};
    const config = configFrom({ require_parent_for_spans: true }, undefined, {
      headersToSpanAttributes: { requestHeaders: ['x-code'] },
      requestHook,
    });

    assert.strictEqual(config.requireParentforSpans, true);
    assert.deepStrictEqual(config.headersToSpanAttributes, {
      requestHeaders: ['x-code'],
    });
    assert.strictEqual(config.requestHook, requestHook);
  });

  it('warns and keeps the in-code value for a wrong-typed property', function () {
    const config = configFrom(
      { require_parent_for_spans: 'yes' },
      { http: { client: { request_captured_headers: 'x-file' } } },
      {
        requireParentforSpans: true,
        headersToSpanAttributes: { requestHeaders: ['x-code'] },
      }
    );

    assert.strictEqual(config.requireParentforSpans, true);
    assert.deepStrictEqual(config.headersToSpanAttributes, {
      requestHeaders: ['x-code'],
    });
    sinon.assert.calledTwice(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-undici',
      `unexpected type for declarative config property "${OWN_PREFIX}.require_parent_for_spans": expected "boolean", got "string"`
    );
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-undici',
      `unexpected type for declarative config property "${GENERAL_PREFIX}.http.client.request_captured_headers": expected array of strings`
    );
  });

  it('warns on an unsupported property', function () {
    configFrom({ require_parent_for_spans: true, not_an_undici_option: true });

    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-undici',
      `unhandled declarative configuration properties: ["${OWN_PREFIX}.not_an_undici_option"]`
    );
  });

  it('does not report unread "general" properties', function () {
    configFrom(
      {},
      {
        http: {
          client: { known_methods: ['GET'] },
          server: { request_captured_headers: ['x-server'] },
        },
      }
    );

    sinon.assert.notCalled(warn);
  });
});

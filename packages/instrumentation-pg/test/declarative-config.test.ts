/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import { diag, DiagLogLevel } from '@opentelemetry/api';
import { createConfigProvider } from '@opentelemetry/sdk-config';
import { PgInstrumentation, PgInstrumentationConfig } from '../src';

const PROP_PREFIX =
  'instrumentation/development.js.@opentelemetry/instrumentation-pg';

function configProviderFor(props: Record<string, unknown>) {
  return createConfigProvider({
    'instrumentation/development': {
      js: { '@opentelemetry/instrumentation-pg': props },
    },
  });
}

describe('PgInstrumentation declarative config', function () {
  let warn: sinon.SinonStub;
  const created: PgInstrumentation[] = [];

  function configFrom(
    props: Record<string, unknown>,
    inCode?: PgInstrumentationConfig
  ): PgInstrumentationConfig {
    const instrumentation = new PgInstrumentation(inCode);
    created.push(instrumentation);
    instrumentation.setConfigProvider(configProviderFor(props));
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

  it('reads supported "js.@opentelemetry/instrumentation-pg.*" config', function () {
    const config = configFrom({
      enhanced_database_reporting: true,
      require_parent_span: true,
      add_sql_commenter_comment_to_queries: true,
      ignore_connect_spans: true,
      enable_trace_context_propagation: true,
      skip_query_text_sanitization: true,
    });

    assert.strictEqual(config.enhancedDatabaseReporting, true);
    assert.strictEqual(config.requireParentSpan, true);
    assert.strictEqual(config.addSqlCommenterCommentToQueries, true);
    assert.strictEqual(config.ignoreConnectSpans, true);
    assert.strictEqual(config.enableTraceContextPropagation, true);
    assert.strictEqual(config.skipQueryTextSanitization, true);
    sinon.assert.notCalled(warn);
  });

  it('prefers declarative config over in-code options', function () {
    const config = configFrom(
      {
        enhanced_database_reporting: false,
        require_parent_span: false,
        add_sql_commenter_comment_to_queries: false,
        ignore_connect_spans: false,
        enable_trace_context_propagation: false,
        skip_query_text_sanitization: false,
      },
      {
        enhancedDatabaseReporting: true,
        requireParentSpan: true,
        addSqlCommenterCommentToQueries: true,
        ignoreConnectSpans: true,
        enableTraceContextPropagation: true,
        skipQueryTextSanitization: true,
      }
    );

    assert.strictEqual(config.enhancedDatabaseReporting, false);
    assert.strictEqual(config.requireParentSpan, false);
    assert.strictEqual(config.addSqlCommenterCommentToQueries, false);
    assert.strictEqual(config.ignoreConnectSpans, false);
    assert.strictEqual(config.enableTraceContextPropagation, false);
    assert.strictEqual(config.skipQueryTextSanitization, false);
  });

  it('leaves unset fields and hooks at their constructor value', function () {
    const requestHook = () => {};
    const config = configFrom(
      { require_parent_span: true },
      { enhancedDatabaseReporting: true, requestHook }
    );

    assert.strictEqual(config.requireParentSpan, true);
    assert.strictEqual(config.enhancedDatabaseReporting, true);
    assert.strictEqual(config.requestHook, requestHook);
  });

  it('warns and keeps the in-code value for a wrong-typed property', function () {
    const config = configFrom(
      { require_parent_span: 'yes' },
      { requireParentSpan: true }
    );

    assert.strictEqual(config.requireParentSpan, true);
    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-pg',
      `unexpected type for declarative config property "${PROP_PREFIX}.require_parent_span": expected "boolean", got "string"`
    );
  });

  it('warns on an unsupported property', function () {
    configFrom({ ignore_connect_spans: true, not_a_pg_option: true });

    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-pg',
      `unhandled declarative configuration properties: ["${PROP_PREFIX}.not_a_pg_option"]`
    );
  });
});

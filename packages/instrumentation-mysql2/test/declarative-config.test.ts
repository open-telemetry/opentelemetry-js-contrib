/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import { diag, DiagLogLevel } from '@opentelemetry/api';
import { createConfigProvider } from '@opentelemetry/sdk-config';
import { MySQL2Instrumentation, MySQL2InstrumentationConfig } from '../src';

const PROP_PREFIX =
  'instrumentation/development.js.@opentelemetry/instrumentation-mysql2';

function configProviderFor(props: Record<string, unknown>) {
  return createConfigProvider({
    'instrumentation/development': {
      js: { '@opentelemetry/instrumentation-mysql2': props },
    },
  });
}

describe('MySQL2Instrumentation declarative config', function () {
  let warn: sinon.SinonStub;
  const created: MySQL2Instrumentation[] = [];

  function configFrom(
    props: Record<string, unknown>,
    inCode?: MySQL2InstrumentationConfig
  ): MySQL2InstrumentationConfig {
    const instrumentation = new MySQL2Instrumentation(inCode);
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

  it('reads supported "js.@opentelemetry/instrumentation-mysql2.*" config', function () {
    const config = configFrom({
      mask_statement: true,
      add_sql_commenter_comment_to_queries: true,
    });

    assert.strictEqual(config.maskStatement, true);
    assert.strictEqual(config.addSqlCommenterCommentToQueries, true);
    sinon.assert.notCalled(warn);
  });

  it('prefers declarative config over in-code options', function () {
    const config = configFrom(
      {
        mask_statement: false,
        add_sql_commenter_comment_to_queries: false,
      },
      {
        maskStatement: true,
        addSqlCommenterCommentToQueries: true,
      }
    );

    assert.strictEqual(config.maskStatement, false);
    assert.strictEqual(config.addSqlCommenterCommentToQueries, false);
  });

  it('leaves unset fields and hooks at their constructor value', function () {
    const maskStatementHook = (query: string) => query;
    const responseHook = () => {};
    const config = configFrom(
      { mask_statement: true },
      {
        addSqlCommenterCommentToQueries: true,
        maskStatementHook,
        responseHook,
      }
    );

    assert.strictEqual(config.maskStatement, true);
    assert.strictEqual(config.addSqlCommenterCommentToQueries, true);
    assert.strictEqual(config.maskStatementHook, maskStatementHook);
    assert.strictEqual(config.responseHook, responseHook);
  });

  it('warns and keeps the in-code value for a wrong-typed property', function () {
    const config = configFrom(
      { mask_statement: 'yes' },
      { maskStatement: true }
    );

    assert.strictEqual(config.maskStatement, true);
    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-mysql2',
      `unexpected type for declarative config property "${PROP_PREFIX}.mask_statement": expected "boolean", got "string"`
    );
  });

  it('warns on an unsupported property', function () {
    configFrom({ mask_statement: true, not_a_mysql2_option: true });

    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-mysql2',
      `unhandled declarative configuration properties: ["${PROP_PREFIX}.not_a_mysql2_option"]`
    );
  });
});

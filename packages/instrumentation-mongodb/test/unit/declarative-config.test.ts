/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import { diag, DiagLogLevel } from '@opentelemetry/api';
import { createConfigProvider } from '@opentelemetry/sdk-config';
import {
  MongoDBInstrumentation,
  MongoDBInstrumentationConfig,
} from '../../src';

const PROP_PREFIX =
  'instrumentation/development.js.@opentelemetry/instrumentation-mongodb';

function configProviderFor(props: Record<string, unknown>) {
  return createConfigProvider({
    'instrumentation/development': {
      js: { '@opentelemetry/instrumentation-mongodb': props },
    },
  });
}

describe('MongoDBInstrumentation declarative config', function () {
  let warn: sinon.SinonStub;
  const created: MongoDBInstrumentation[] = [];

  function configFrom(
    props: Record<string, unknown>,
    inCode?: MongoDBInstrumentationConfig
  ): MongoDBInstrumentationConfig {
    const instrumentation = new MongoDBInstrumentation(inCode);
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

  it('reads supported "js.@opentelemetry/instrumentation-mongodb.*" config', function () {
    const config = configFrom({
      enhanced_database_reporting: true,
      require_parent_span: false,
    });

    assert.strictEqual(config.enhancedDatabaseReporting, true);
    assert.strictEqual(config.requireParentSpan, false);
    sinon.assert.notCalled(warn);
  });

  it('prefers declarative config over in-code options', function () {
    const config = configFrom(
      {
        enhanced_database_reporting: false,
        require_parent_span: true,
      },
      {
        enhancedDatabaseReporting: true,
        requireParentSpan: false,
      }
    );

    assert.strictEqual(config.enhancedDatabaseReporting, false);
    assert.strictEqual(config.requireParentSpan, true);
  });

  it('leaves unset fields and hooks at their constructor value', function () {
    const responseHook = () => {};
    const config = configFrom(
      { enhanced_database_reporting: true },
      { requireParentSpan: false, responseHook }
    );

    assert.strictEqual(config.enhancedDatabaseReporting, true);
    assert.strictEqual(config.requireParentSpan, false);
    assert.strictEqual(config.responseHook, responseHook);
  });

  it('keeps the requireParentSpan default when unset', function () {
    const config = configFrom({ enhanced_database_reporting: true });

    assert.strictEqual(config.requireParentSpan, true);
  });

  it('warns and keeps the in-code value for a wrong-typed property', function () {
    const config = configFrom(
      { require_parent_span: 'no' },
      { requireParentSpan: false }
    );

    assert.strictEqual(config.requireParentSpan, false);
    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-mongodb',
      `unexpected type for declarative config property "${PROP_PREFIX}.require_parent_span": expected "boolean", got "string"`
    );
  });

  it('warns on an unsupported property', function () {
    configFrom({ require_parent_span: false, not_a_mongodb_option: true });

    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-mongodb',
      `unhandled declarative configuration properties: ["${PROP_PREFIX}.not_a_mongodb_option"]`
    );
  });
});

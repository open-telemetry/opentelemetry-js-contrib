/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import { diag, DiagLogLevel, SeverityNumber } from '@opentelemetry/api';
import { createConfigProvider } from '@opentelemetry/sdk-config';
import { WinstonInstrumentation, WinstonInstrumentationConfig } from '../src';
import { severityNumberFromText } from '../src/severity-text';

const PROP_PREFIX =
  'instrumentation/development.js.@opentelemetry/instrumentation-winston';

function configProviderFor(props: Record<string, unknown>) {
  return createConfigProvider({
    'instrumentation/development': {
      js: { '@opentelemetry/instrumentation-winston': props },
    },
  });
}

describe('WinstonInstrumentation declarative config', function () {
  let warn: sinon.SinonStub;
  const created: WinstonInstrumentation[] = [];

  function configFrom(
    props: Record<string, unknown>,
    inCode?: WinstonInstrumentationConfig
  ): WinstonInstrumentationConfig {
    const instrumentation = new WinstonInstrumentation(inCode);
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

  it('reads supported "js.@opentelemetry/instrumentation-winston.*" config', function () {
    const config = configFrom({
      disable_log_sending: true,
      disable_log_correlation: true,
      log_severity: 'warn2',
    });

    assert.strictEqual(config.disableLogSending, true);
    assert.strictEqual(config.disableLogCorrelation, true);
    assert.strictEqual(config.logSeverity, SeverityNumber.WARN2);
    sinon.assert.notCalled(warn);
  });

  it('prefers declarative config over in-code options', function () {
    const config = configFrom(
      {
        disable_log_sending: false,
        disable_log_correlation: false,
        log_severity: 'error',
      },
      {
        disableLogSending: true,
        disableLogCorrelation: true,
        logSeverity: SeverityNumber.DEBUG,
      }
    );

    assert.strictEqual(config.disableLogSending, false);
    assert.strictEqual(config.disableLogCorrelation, false);
    assert.strictEqual(config.logSeverity, SeverityNumber.ERROR);
  });

  it('leaves unset fields, severityMapping and logHook at their constructor value', function () {
    const logHook = () => {};
    const severityMapping = { notice: SeverityNumber.INFO2 };
    const config = configFrom(
      { disable_log_correlation: true },
      { logSeverity: SeverityNumber.INFO, severityMapping, logHook }
    );

    assert.strictEqual(config.disableLogCorrelation, true);
    assert.strictEqual(config.logSeverity, SeverityNumber.INFO);
    assert.strictEqual(config.severityMapping, severityMapping);
    assert.strictEqual(config.logHook, logHook);
  });

  it('warns and keeps the in-code value for a wrong-typed property', function () {
    const config = configFrom(
      { disable_log_sending: 'yes' },
      { disableLogSending: true }
    );

    assert.strictEqual(config.disableLogSending, true);
    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-winston',
      `unexpected type for declarative config property "${PROP_PREFIX}.disable_log_sending": expected "boolean", got "string"`
    );
  });

  it('warns and keeps the in-code value for a numeric log_severity', function () {
    const config = configFrom(
      { log_severity: 13 },
      { logSeverity: SeverityNumber.INFO }
    );

    assert.strictEqual(config.logSeverity, SeverityNumber.INFO);
    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-winston',
      `unexpected type for declarative config property "${PROP_PREFIX}.log_severity": expected "string", got "number"`
    );
  });

  it('warns and keeps the in-code value for an unknown log_severity', function () {
    const config = configFrom(
      { log_severity: 'WARN' },
      { logSeverity: SeverityNumber.INFO }
    );

    assert.strictEqual(config.logSeverity, SeverityNumber.INFO);
    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-winston',
      `unexpected value for declarative config property "${PROP_PREFIX}.log_severity": expected a severity such as "info" or "warn2", got "WARN"`
    );
  });

  it('warns on an unsupported property', function () {
    configFrom({ disable_log_sending: true, severity_mapping: { a: 'info' } });

    sinon.assert.calledOnce(warn);
    sinon.assert.calledWithMatch(
      warn,
      '@opentelemetry/instrumentation-winston',
      `unhandled declarative configuration properties: ["${PROP_PREFIX}.severity_mapping.a"]`
    );
  });
});

describe('severityNumberFromText', function () {
  it('maps every severity name in the config schema', function () {
    const names = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
    names.forEach((name, i) => {
      ['', '2', '3', '4'].forEach((suffix, j) => {
        assert.strictEqual(
          severityNumberFromText(name + suffix),
          i * 4 + j + 1
        );
      });
    });
  });

  it('returns undefined for other text', function () {
    for (const text of [
      '',
      'INFO',
      'Info',
      'unspecified',
      'info5',
      'info1',
      ' info',
    ]) {
      assert.strictEqual(severityNumberFromText(text), undefined, text);
    }
  });
});

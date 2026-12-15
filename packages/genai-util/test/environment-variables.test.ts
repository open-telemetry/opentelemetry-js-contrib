/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import type { DiagLogger } from '@opentelemetry/api';
import {
  ENV_GENAI_CAPTURE_CONTENT,
  getContentCaptureMode,
  parseContentCaptureMode,
} from '../src/environment-variables';

function createRecordingDiag(): {
  logger: DiagLogger;
  warnings: Array<{ message: string; args: unknown[] }>;
} {
  const warnings: Array<{ message: string; args: unknown[] }> = [];
  const noop = () => {};
  return {
    warnings,
    logger: {
      verbose: noop,
      debug: noop,
      info: noop,
      warn: (message: string, ...args: unknown[]) => {
        warnings.push({ message, args });
      },
      error: noop,
    },
  };
}

describe('Environment Variables and Content Capture', () => {
  describe('constants', () => {
    it('should define expected environment variable names', () => {
      assert.strictEqual(
        ENV_GENAI_CAPTURE_CONTENT,
        'OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT'
      );
    });
  });

  describe('parseContentCaptureMode', () => {
    it('should return "no_content" for undefined or null without warning', () => {
      const { logger, warnings } = createRecordingDiag();
      assert.strictEqual(parseContentCaptureMode(undefined), 'no_content');
      assert.strictEqual(
        parseContentCaptureMode(undefined, logger),
        'no_content'
      );
      assert.strictEqual(parseContentCaptureMode(null, logger), 'no_content');
      assert.strictEqual(warnings.length, 0);
    });

    it('should parse SPAN_ONLY case-insensitively', () => {
      const { logger, warnings } = createRecordingDiag();
      assert.strictEqual(
        parseContentCaptureMode('span_only', logger),
        'span_only'
      );
      assert.strictEqual(
        parseContentCaptureMode('SPAN_ONLY', logger),
        'span_only'
      );
      assert.strictEqual(
        parseContentCaptureMode('Span_Only', logger),
        'span_only'
      );
      assert.strictEqual(
        parseContentCaptureMode('  span_only  ', logger),
        'span_only'
      );
      assert.strictEqual(
        parseContentCaptureMode('  SPAN_ONLY  ', logger),
        'span_only'
      );
      assert.strictEqual(warnings.length, 0);
    });

    it('should parse NO_CONTENT case-insensitively and treat blank values as no_content', () => {
      const { logger, warnings } = createRecordingDiag();
      assert.strictEqual(
        parseContentCaptureMode('no_content', logger),
        'no_content'
      );
      assert.strictEqual(
        parseContentCaptureMode('NO_CONTENT', logger),
        'no_content'
      );
      assert.strictEqual(
        parseContentCaptureMode('No_Content', logger),
        'no_content'
      );
      assert.strictEqual(
        parseContentCaptureMode('  NO_CONTENT  ', logger),
        'no_content'
      );
      assert.strictEqual(parseContentCaptureMode('', logger), 'no_content');
      assert.strictEqual(parseContentCaptureMode('   ', logger), 'no_content');
      assert.strictEqual(warnings.length, 0);
    });

    it('should warn and fall back to "no_content" for unknown, legacy, or unsupported values', () => {
      const invalidValues: unknown[] = [
        'none',
        'NONE',
        'span',
        'SPAN',
        'true',
        'false',
        '1',
        '0',
        'event_only',
        'EVENT_ONLY',
        'span_and_event',
        'SPAN_AND_EVENT',
        'unknown_mode',
        true,
        false,
        1,
        {
          toString() {
            throw new Error('hostile value');
          },
        },
      ];

      const { logger, warnings } = createRecordingDiag();
      for (const value of invalidValues) {
        assert.strictEqual(
          parseContentCaptureMode(value, logger),
          'no_content'
        );
      }

      assert.strictEqual(warnings.length, invalidValues.length);
      for (const warning of warnings) {
        assert.strictEqual(
          warning.message,
          'Invalid GenAI content capture mode; defaulting to no_content'
        );
        assert.deepStrictEqual(warning.args, []);
      }
    });
  });

  describe('getContentCaptureMode', () => {
    const origEnv = process.env[ENV_GENAI_CAPTURE_CONTENT];
    const origLegacyEnv =
      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT;

    afterEach(() => {
      if (origEnv !== undefined) {
        process.env[ENV_GENAI_CAPTURE_CONTENT] = origEnv;
      } else {
        delete process.env[ENV_GENAI_CAPTURE_CONTENT];
      }
      if (origLegacyEnv !== undefined) {
        process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT =
          origLegacyEnv;
      } else {
        delete process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT;
      }
    });

    it('should respect config when environment variable is not set', () => {
      delete process.env[ENV_GENAI_CAPTURE_CONTENT];
      assert.strictEqual(getContentCaptureMode('span_only'), 'span_only');
      assert.strictEqual(getContentCaptureMode('no_content'), 'no_content');
      assert.strictEqual(getContentCaptureMode(undefined), 'no_content');
      assert.strictEqual(getContentCaptureMode(), 'no_content');
    });

    it('should prioritize explicit config over environment variable', () => {
      process.env[ENV_GENAI_CAPTURE_CONTENT] = 'SPAN_ONLY';
      assert.strictEqual(getContentCaptureMode('no_content'), 'no_content');
      assert.strictEqual(getContentCaptureMode(undefined), 'span_only');
      assert.strictEqual(getContentCaptureMode(), 'span_only');

      process.env[ENV_GENAI_CAPTURE_CONTENT] = 'span_only';
      assert.strictEqual(getContentCaptureMode('no_content'), 'no_content');
      assert.strictEqual(getContentCaptureMode(undefined), 'span_only');

      process.env[ENV_GENAI_CAPTURE_CONTENT] = 'NO_CONTENT';
      assert.strictEqual(getContentCaptureMode('span_only'), 'span_only');
      assert.strictEqual(getContentCaptureMode(undefined), 'no_content');

      process.env[ENV_GENAI_CAPTURE_CONTENT] = 'no_content';
      assert.strictEqual(getContentCaptureMode('span_only'), 'span_only');
      assert.strictEqual(getContentCaptureMode(undefined), 'no_content');
    });

    it('should fail closed when explicit config is invalid even if env var is SPAN_ONLY', () => {
      const { logger, warnings } = createRecordingDiag();
      process.env[ENV_GENAI_CAPTURE_CONTENT] = 'SPAN_ONLY';
      assert.strictEqual(
        getContentCaptureMode('invalid' as unknown as 'no_content', logger),
        'no_content'
      );
      assert.strictEqual(warnings.length, 1);
    });

    it('should ignore the removed legacy OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT env var', () => {
      delete process.env[ENV_GENAI_CAPTURE_CONTENT];
      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT =
        'SPAN_ONLY';
      assert.strictEqual(getContentCaptureMode(), 'no_content');
      assert.strictEqual(getContentCaptureMode('no_content'), 'no_content');
    });

    it('should default to no_content when environment variable is empty or whitespace and config is unset', () => {
      process.env[ENV_GENAI_CAPTURE_CONTENT] = '';
      assert.strictEqual(getContentCaptureMode(), 'no_content');
      assert.strictEqual(getContentCaptureMode('span_only'), 'span_only');

      process.env[ENV_GENAI_CAPTURE_CONTENT] = '   ';
      assert.strictEqual(getContentCaptureMode(), 'no_content');
      assert.strictEqual(getContentCaptureMode('span_only'), 'span_only');
    });

    it('should fail closed with a warning when environment variable is invalid and config is unset', () => {
      const { logger, warnings } = createRecordingDiag();
      process.env[ENV_GENAI_CAPTURE_CONTENT] = 'invalid_value';
      assert.strictEqual(
        getContentCaptureMode(undefined, logger),
        'no_content'
      );
      assert.strictEqual(warnings.length, 1);
    });
  });
});

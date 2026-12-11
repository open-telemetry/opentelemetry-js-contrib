/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { getTestSpans } from '@opentelemetry/contrib-test-utils';
import {
  GEN_AI_OPERATION_NAME_VALUE_EXECUTE_TOOL,
  GEN_AI_TOOL_TYPE_VALUE_FUNCTION,
} from '@opentelemetry/genai-util';
import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { expect } from 'expect';
import { z } from 'zod';

import { instrumentation } from './load-instrumentation';
import {
  DynamicTool,
  JSONToolOutput,
  StringToolOutput,
} from 'beeai-framework/tools/base';
import {
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_TOOL_CALL_ARGUMENTS,
  ATTR_GEN_AI_TOOL_CALL_RESULT,
  ATTR_GEN_AI_TOOL_DESCRIPTION,
  ATTR_GEN_AI_TOOL_NAME,
  ATTR_GEN_AI_TOOL_TYPE,
  CAPTURE_ENV_KEY,
  LEGACY_CAPTURE_ENV_KEY,
  METRIC_GEN_AI_EXECUTE_TOOL_DURATION,
  setupBeeAITestSuite,
} from './helpers';

describe('BeeAIInstrumentation - Tool', () => {
  const { getMetricReader } = setupBeeAITestSuite();

  describe('Tool instrumentation (ToolInvocation)', () => {
    it('emits an INTERNAL execute_tool span without arguments or result by default', async () => {
      const calculator = new DynamicTool({
        name: 'calculator',
        description: 'Evaluates expressions',
        inputSchema: z.object({ expression: z.string() }),
        handler: async input =>
          new StringToolOutput(`result:${input.expression}`),
      });

      const output = await calculator.run({ expression: '2+2' });
      expect(output.getTextContent()).toBe('result:2+2');

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];

      expect(span.name).toBe('execute_tool calculator');
      expect(span.kind).toBe(SpanKind.INTERNAL);
      expect(span.status.code).toBe(SpanStatusCode.UNSET);
      expect(span.attributes[ATTR_GEN_AI_OPERATION_NAME]).toBe(
        GEN_AI_OPERATION_NAME_VALUE_EXECUTE_TOOL
      );
      expect(span.attributes[ATTR_GEN_AI_TOOL_NAME]).toBe('calculator');
      expect(span.attributes[ATTR_GEN_AI_TOOL_DESCRIPTION]).toBe(
        'Evaluates expressions'
      );
      expect(span.attributes[ATTR_GEN_AI_TOOL_TYPE]).toBe(
        GEN_AI_TOOL_TYPE_VALUE_FUNCTION
      );
      expect(span.attributes[ATTR_GEN_AI_TOOL_CALL_ARGUMENTS]).toBeUndefined();
      expect(span.attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]).toBeUndefined();

      const { resourceMetrics } = await getMetricReader().collect();
      const toolDuration = resourceMetrics.scopeMetrics[0]?.metrics.find(
        m => m.descriptor.name === METRIC_GEN_AI_EXECUTE_TOOL_DURATION
      );
      expect(toolDuration?.dataPoints.length).toBe(1);
    });

    it('captures tool arguments and results without stripping user domain keys when content capture is enabled', async () => {
      process.env[CAPTURE_ENV_KEY] = 'span_only';

      const jsonTool = new DynamicTool({
        name: 'weather_lookup',
        description: 'Fetches weather data',
        inputSchema: z.object({
          city: z.string(),
          result: z.string().optional(),
          _id: z.string().optional(),
        }),
        handler: async input =>
          new JSONToolOutput({
            _id: input._id ?? 'doc_1',
            city: input.city,
            tempC: 22,
            tokens: ['user-domain-token'],
            client: { name: 'weather-api' },
            createdBy: { id: 5 },
          }),
      });

      const output = await jsonTool.run({
        city: 'Berlin',
        result: 'expected-input-field',
        _id: 'req_42',
      });
      expect(output.result.city).toBe('Berlin');

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];

      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_TOOL_CALL_ARGUMENTS] as string)
      ).toEqual({
        city: 'Berlin',
        result: 'expected-input-field',
        _id: 'req_42',
      });
      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_TOOL_CALL_RESULT] as string)
      ).toEqual({
        _id: 'req_42',
        city: 'Berlin',
        tempC: 22,
        tokens: ['user-domain-token'],
        client: { name: 'weather-api' },
        createdBy: { id: 5 },
      });
    });

    it('records error telemetry on tool failure without setting tool.call.result', async () => {
      instrumentation.setConfig({ captureContent: 'span_only' });
      const failingTool = new DynamicTool({
        name: 'failing_tool',
        description: 'Always throws',
        inputSchema: z.object({ query: z.string() }),
        handler: async () => {
          throw new Error('Database connection failed');
        },
      });

      await expect(failingTool.run({ query: 'test' })).rejects.toThrow();

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];

      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes[ATTR_ERROR_TYPE]).toBe('ToolError');
      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_TOOL_CALL_ARGUMENTS] as string)
      ).toEqual({ query: 'test' });
      expect(span.attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]).toBeUndefined();
    });

    it('honors dynamic OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT resolution and per-instrumentation config overrides', async () => {
      const echoTool = new DynamicTool({
        name: 'echo_tool',
        description: 'Echoes input',
        inputSchema: z.object({ text: z.string() }),
        handler: async input => new StringToolOutput(`echo:${input.text}`),
      });

      // 1. Default (config unset, env unset) disables capture and warms the cached handler.
      await echoTool.run({ text: 'default' });
      expect(
        getTestSpans()[0].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]
      ).toBeUndefined();

      // 2. Removed legacy env var and invalid legacy values fail closed.
      process.env[LEGACY_CAPTURE_ENV_KEY] = 'SPAN_ONLY';
      await echoTool.run({ text: 'legacy-env' });
      expect(
        getTestSpans()[1].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]
      ).toBeUndefined();
      delete process.env[LEGACY_CAPTURE_ENV_KEY];

      process.env[CAPTURE_ENV_KEY] = 'true';
      await echoTool.run({ text: 'legacy-bool' });
      expect(
        getTestSpans()[2].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]
      ).toBeUndefined();

      // 3. Setting OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT takes effect dynamically on the cached handler.
      process.env[CAPTURE_ENV_KEY] = 'SPAN_ONLY';
      await echoTool.run({ text: 'env-enabled' });
      expect(getTestSpans()[3].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]).toBe(
        'echo:env-enabled'
      );

      // 4. Explicit per-instrumentation config overrides the env var (opt-out).
      instrumentation.setConfig({ captureContent: 'no_content' });
      await echoTool.run({ text: 'config-opt-out' });
      expect(
        getTestSpans()[4].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]
      ).toBeUndefined();

      // 5. Clearing the explicit override falls back to the dynamic env var.
      instrumentation.setConfig({});
      await echoTool.run({ text: 'fallback-env' });
      expect(getTestSpans()[5].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]).toBe(
        'echo:fallback-env'
      );

      // 6. Updating the env var dynamically disables capture without setConfig().
      process.env[CAPTURE_ENV_KEY] = 'NO_CONTENT';
      await echoTool.run({ text: 'env-disabled' });
      expect(
        getTestSpans()[6].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]
      ).toBeUndefined();

      // 7. Explicit per-instrumentation opt-in overrides NO_CONTENT env var.
      instrumentation.setConfig({ captureContent: 'span_only' });
      await echoTool.run({ text: 'config-opt-in' });
      expect(getTestSpans()[7].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]).toBe(
        'echo:config-opt-in'
      );

      // 8. Invalid explicit config fails closed even when env var is SPAN_ONLY.
      process.env[CAPTURE_ENV_KEY] = 'SPAN_ONLY';
      instrumentation.setConfig({
        captureContent: 'none' as unknown as 'no_content',
      });
      await echoTool.run({ text: 'invalid-config' });
      expect(
        getTestSpans()[8].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]
      ).toBeUndefined();
    });

    it('keeps in-flight invocation capture consistent when OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT changes mid-run', async () => {
      process.env[CAPTURE_ENV_KEY] = 'SPAN_ONLY';
      const mutatingTool = new DynamicTool({
        name: 'mutating_env_tool',
        description: 'Changes capture env mid-run',
        inputSchema: z.object({ text: z.string() }),
        handler: async input => {
          process.env[CAPTURE_ENV_KEY] = 'NO_CONTENT';
          return new StringToolOutput(`done:${input.text}`);
        },
      });

      await mutatingTool.run({ text: 'in-flight' });
      await mutatingTool.run({ text: 'after-change' });

      const spans = getTestSpans();
      expect(spans).toHaveLength(2);
      expect(
        JSON.parse(
          spans[0].attributes[ATTR_GEN_AI_TOOL_CALL_ARGUMENTS] as string
        )
      ).toEqual({ text: 'in-flight' });
      expect(spans[0].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]).toBe(
        'done:in-flight'
      );
      expect(
        spans[1].attributes[ATTR_GEN_AI_TOOL_CALL_ARGUMENTS]
      ).toBeUndefined();
      expect(spans[1].attributes[ATTR_GEN_AI_TOOL_CALL_RESULT]).toBeUndefined();
    });
  });
});

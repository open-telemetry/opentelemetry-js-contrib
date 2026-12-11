/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { context, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { getTestSpans } from '@opentelemetry/contrib-test-utils';
import {
  ATTR_GEN_AI_OUTPUT_TYPE,
  GEN_AI_OPERATION_NAME_VALUE_CHAT,
  GEN_AI_OUTPUT_TYPE_VALUE_JSON,
  GEN_AI_PROVIDER_NAME_VALUE_IBM_WATSONX_AI,
  GEN_AI_PROVIDER_NAME_VALUE_OLLAMA,
  GEN_AI_PROVIDER_NAME_VALUE_OPENAI,
} from '@opentelemetry/genai-util';
import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { expect } from 'expect';
import * as sinon from 'sinon';
import { z } from 'zod';

import { instrumentation } from './load-instrumentation';
import type * as bee from 'beeai-framework';
import { ChatModel, ChatModelOutput } from 'beeai-framework/backend/chat';
import {
  AssistantMessage,
  SystemMessage,
  ToolMessage,
  UserMessage,
} from 'beeai-framework/backend/message';
import { SlidingCache } from 'beeai-framework/cache/slidingCache';
import { UnconstrainedCache } from 'beeai-framework/cache/unconstrainedCache';
import { Logger } from 'beeai-framework/logger/logger';
import { DynamicTool, StringToolOutput } from 'beeai-framework/tools/base';
import { convertBeeAIMessage, mapProviderName } from '../src/utils';
import {
  ATTR_GEN_AI_INPUT_MESSAGES,
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_OUTPUT_MESSAGES,
  ATTR_GEN_AI_PROVIDER_NAME,
  ATTR_GEN_AI_REQUEST_CHOICE_COUNT,
  ATTR_GEN_AI_REQUEST_FREQUENCY_PENALTY,
  ATTR_GEN_AI_REQUEST_MAX_TOKENS,
  ATTR_GEN_AI_REQUEST_MODEL,
  ATTR_GEN_AI_REQUEST_PRESENCE_PENALTY,
  ATTR_GEN_AI_REQUEST_SEED,
  ATTR_GEN_AI_REQUEST_STOP_SEQUENCES,
  ATTR_GEN_AI_REQUEST_STREAM,
  ATTR_GEN_AI_REQUEST_TEMPERATURE,
  ATTR_GEN_AI_REQUEST_TOP_K,
  ATTR_GEN_AI_REQUEST_TOP_P,
  ATTR_GEN_AI_RESPONSE_FINISH_REASONS,
  ATTR_GEN_AI_RESPONSE_ID,
  ATTR_GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK,
  ATTR_GEN_AI_SYSTEM_INSTRUCTIONS,
  ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
  ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_DURATION,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_TIME_PER_OUTPUT_CHUNK,
  METRIC_GEN_AI_CLIENT_INFERENCE_TIME_TO_FIRST_CHUNK,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS,
  MockChatModel,
  setupBeeAITestSuite,
} from './helpers';

describe('BeeAIInstrumentation - ChatModel', () => {
  const { getMetricReader } = setupBeeAITestSuite();

  describe('Provider mapping', () => {
    it('maps BeeAI provider identifiers to OpenTelemetry GenAI provider names', () => {
      expect(mapProviderName('openai')).toBe(GEN_AI_PROVIDER_NAME_VALUE_OPENAI);
      expect(mapProviderName('watsonx')).toBe(
        GEN_AI_PROVIDER_NAME_VALUE_IBM_WATSONX_AI
      );
      expect(mapProviderName('ollama')).toBe(GEN_AI_PROVIDER_NAME_VALUE_OLLAMA);
      expect(mapProviderName('google-vertex')).toBe('gcp.vertex_ai');
      expect(mapProviderName('amazon-bedrock')).toBe('aws.bedrock');
      expect(mapProviderName('azure-openai')).toBe('azure.ai.openai');
      expect(mapProviderName('xai')).toBe('x_ai');
      expect(mapProviderName('custom-provider')).toBe('custom-provider');
      expect(mapProviderName('')).toBe('beeai');
    });
  });

  describe('ChatModel instrumentation (InferenceInvocation)', () => {
    it('emits a conformant CLIENT chat span and metrics without content by default', async () => {
      const llm = new MockChatModel({
        modelId: 'gpt-4o',
        providerId: 'openai',
        parameters: {
          temperature: 0.5,
          topP: 0.9,
          topK: 40,
          maxTokens: 256,
          frequencyPenalty: 0.1,
          presencePenalty: 0.2,
          n: 2,
          seed: 42,
          stopSequences: ['STOP'],
        },
      });

      const response = await llm.create({
        messages: [
          new SystemMessage('Be concise.'),
          new UserMessage('Hello BeeAI!'),
        ],
      });

      expect(response.getTextContent()).toBe('Mock response from model');

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];

      expect(span.name).toBe('chat gpt-4o');
      expect(span.kind).toBe(SpanKind.CLIENT);
      expect(span.status.code).toBe(SpanStatusCode.UNSET);
      expect(span.attributes[ATTR_GEN_AI_OPERATION_NAME]).toBe(
        GEN_AI_OPERATION_NAME_VALUE_CHAT
      );
      expect(span.attributes[ATTR_GEN_AI_PROVIDER_NAME]).toBe(
        GEN_AI_PROVIDER_NAME_VALUE_OPENAI
      );
      expect(span.attributes[ATTR_GEN_AI_REQUEST_MODEL]).toBe('gpt-4o');
      expect(span.attributes[ATTR_GEN_AI_REQUEST_TEMPERATURE]).toBe(0.5);
      expect(span.attributes[ATTR_GEN_AI_REQUEST_TOP_P]).toBe(0.9);
      expect(span.attributes[ATTR_GEN_AI_REQUEST_TOP_K]).toBe(40);
      expect(span.attributes[ATTR_GEN_AI_REQUEST_MAX_TOKENS]).toBe(256);
      expect(span.attributes[ATTR_GEN_AI_REQUEST_FREQUENCY_PENALTY]).toBe(0.1);
      expect(span.attributes[ATTR_GEN_AI_REQUEST_PRESENCE_PENALTY]).toBe(0.2);
      expect(span.attributes[ATTR_GEN_AI_REQUEST_CHOICE_COUNT]).toBe(2);
      expect(span.attributes[ATTR_GEN_AI_REQUEST_SEED]).toBe(42);
      expect(span.attributes[ATTR_GEN_AI_REQUEST_STOP_SEQUENCES]).toEqual([
        'STOP',
      ]);
      expect(span.attributes[ATTR_GEN_AI_RESPONSE_ID]).toBe('resp_123');
      expect(span.attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'stop',
      ]);
      expect(span.attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS]).toBe(12);
      expect(span.attributes[ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(8);
      expect(span.attributes[ATTR_GEN_AI_INPUT_MESSAGES]).toBeUndefined();
      expect(span.attributes[ATTR_GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
      expect(span.attributes[ATTR_GEN_AI_SYSTEM_INSTRUCTIONS]).toBeUndefined();

      const { resourceMetrics } = await getMetricReader().collect();
      const metricNames =
        resourceMetrics.scopeMetrics[0]?.metrics.map(m => m.descriptor.name) ??
        [];
      expect(metricNames).toEqual(
        expect.arrayContaining([
          METRIC_GEN_AI_CLIENT_INFERENCE_DURATION,
          METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS,
          METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS,
          METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS,
          METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS,
        ])
      );
    });

    it('captures system instructions, input messages, and output messages when captureContent is span_only', async () => {
      instrumentation.setConfig({ captureContent: 'span_only' });
      const llm = new MockChatModel({
        modelId: 'llama3.1',
        providerId: 'ollama',
      });

      await llm.create({
        messages: [
          new SystemMessage('You are a helpful assistant.'),
          new UserMessage([
            { type: 'text', text: 'Describe this image' },
            {
              type: 'image',
              image: 'https://example.com/photo.png',
              mediaType: 'image/png',
            },
          ]),
        ],
      });

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];

      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_SYSTEM_INSTRUCTIONS] as string)
      ).toEqual([{ type: 'text', content: 'You are a helpful assistant.' }]);

      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_INPUT_MESSAGES] as string)
      ).toEqual([
        {
          role: 'user',
          parts: [
            { type: 'text', content: 'Describe this image' },
            {
              type: 'uri',
              modality: 'image',
              uri: 'https://example.com/photo.png',
              mime_type: 'image/png',
            },
          ],
        },
      ]);

      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_OUTPUT_MESSAGES] as string)
      ).toEqual([
        {
          role: 'assistant',
          parts: [{ type: 'text', content: 'Mock response from model' }],
        },
      ]);
    });

    it('records streaming TTFT, time per output chunk metrics, and coalesced output messages when stream is true', async () => {
      instrumentation.setConfig({ captureContent: 'span_only' });
      const chunk1 = new ChatModelOutput([new AssistantMessage('Hello ')]);
      const chunk2 = new ChatModelOutput(
        [new AssistantMessage('world!')],
        {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
        },
        'stop'
      );
      const llm = new MockChatModel({
        modelId: 'llama3.1',
        providerId: 'ollama',
        streamChunks: [chunk1, chunk2],
      });

      const observedTokens: string[] = [];
      const response = await llm
        .create({
          messages: [new UserMessage('Stream test')],
          stream: true,
        })
        .observe(emitter => {
          emitter.on('newToken', ({ value }) => {
            observedTokens.push(value.getTextContent());
          });
        });

      expect(response.getTextContent()).toBe('Hello world!');
      expect(observedTokens).toEqual(['Hello ', 'world!']);

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];

      expect(span.attributes[ATTR_GEN_AI_REQUEST_STREAM]).toBe(true);
      expect(
        typeof span.attributes[ATTR_GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]
      ).toBe('number');
      expect(span.attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'stop',
      ]);
      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_OUTPUT_MESSAGES] as string)
      ).toEqual([
        {
          role: 'assistant',
          parts: [{ type: 'text', content: 'Hello world!' }],
        },
      ]);

      const { resourceMetrics } = await getMetricReader().collect();
      const metrics = resourceMetrics.scopeMetrics[0]?.metrics ?? [];
      const ttftMetric = metrics.find(
        m =>
          m.descriptor.name ===
          METRIC_GEN_AI_CLIENT_INFERENCE_TIME_TO_FIRST_CHUNK
      );
      const tpocMetric = metrics.find(
        m =>
          m.descriptor.name ===
          METRIC_GEN_AI_CLIENT_INFERENCE_TIME_PER_OUTPUT_CHUNK
      );
      expect(ttftMetric?.dataPoints.length).toBe(1);
      expect(tpocMetric?.dataPoints.length).toBe(1);
    });

    it('defaults finish_reasons to error with UNSET status when a stream is aborted early via newToken callback', async () => {
      instrumentation.setConfig({ captureContent: 'span_only' });
      const chunk1 = new ChatModelOutput([new AssistantMessage('Partial ')]);
      const chunk2 = new ChatModelOutput(
        [new AssistantMessage('never reached')],
        {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
        },
        'stop'
      );
      const llm = new MockChatModel({
        modelId: 'llama3.1',
        providerId: 'ollama',
        streamChunks: [chunk1, chunk2],
      });

      const response = await llm
        .create({
          messages: [new UserMessage('Abort stream test')],
          stream: true,
        })
        .observe(emitter => {
          emitter.on('newToken', ({ callbacks }) => {
            callbacks.abort();
          });
        });

      expect(response.getTextContent()).toBe('Partial ');
      expect(response.finishReason).toBeUndefined();

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];

      expect(span.status.code).toBe(SpanStatusCode.UNSET);
      expect(span.attributes[ATTR_ERROR_TYPE]).toBeUndefined();
      expect(span.attributes[ATTR_GEN_AI_REQUEST_STREAM]).toBe(true);
      expect(span.attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'error',
      ]);
      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_OUTPUT_MESSAGES] as string)
      ).toEqual([
        {
          role: 'assistant',
          parts: [{ type: 'text', content: 'Partial ' }],
        },
      ]);
    });

    it('preserves provider finishReason from an earlier stream chunk when a trailing usage-only chunk omits finishReason', async () => {
      const chunk1 = new ChatModelOutput(
        [new AssistantMessage('Complete reply')],
        undefined,
        'stop'
      );
      const chunk2 = new ChatModelOutput(
        [],
        {
          promptTokens: 10,
          completionTokens: 4,
          totalTokens: 14,
        },
        undefined
      );
      const llm = new MockChatModel({
        modelId: 'granite-3-8b-instruct',
        providerId: 'watsonx',
        streamChunks: [chunk1, chunk2],
      });

      const response = await llm.create({
        messages: [new UserMessage('Trailing usage chunk test')],
        stream: true,
      });

      expect(response.getTextContent()).toBe('Complete reply');
      expect(response.finishReason).toBe('stop');

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];

      expect(span.status.code).toBe(SpanStatusCode.UNSET);
      expect(span.attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'stop',
      ]);
      expect(span.attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS]).toBe(10);
      expect(span.attributes[ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(4);
    });

    it('instruments ChatModel.createStructure and sets gen_ai.output.type to json', async () => {
      instrumentation.setConfig({ captureContent: 'span_only' });
      const llm = new MockChatModel({
        modelId: 'gpt-4o',
        providerId: 'openai',
        responses: [
          () =>
            new ChatModelOutput(
              [new AssistantMessage('{"city":"Paris","population":2161000}')],
              { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
              'stop'
            ),
        ],
      });

      const schema = z.object({
        city: z.string(),
        population: z.number(),
      });

      const res = await llm.createStructure({
        schema,
        messages: [new UserMessage('Give info about Paris')],
      });

      expect(res.object).toEqual({ city: 'Paris', population: 2161000 });

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];
      expect(span.name).toBe('chat gpt-4o');
      expect(span.attributes[ATTR_GEN_AI_OUTPUT_TYPE]).toBe(
        GEN_AI_OUTPUT_TYPE_VALUE_JSON
      );
      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_OUTPUT_MESSAGES] as string)
      ).toEqual([
        {
          role: 'assistant',
          parts: [
            {
              type: 'text',
              content: '{"city":"Paris","population":2161000}',
            },
          ],
        },
      ]);
    });

    it('records error telemetry when ChatModel.create fails and preserves original error', async () => {
      const llm = new MockChatModel({
        modelId: 'llama3.1',
        providerId: 'ollama',
        responses: [
          () => {
            throw new Error('Model backend unavailable');
          },
        ],
      });

      await expect(
        llm.create({ messages: [new UserMessage('Hi')] })
      ).rejects.toThrow();

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes[ATTR_ERROR_TYPE]).toBe('ChatModelError');
      expect(span.attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'error',
      ]);
    });

    it('preserves distinct output messages per candidate on non-streaming multi-choice (n > 1) responses', async () => {
      instrumentation.setConfig({ captureContent: 'span_only' });
      const llm = new MockChatModel({
        modelId: 'granite-3-8b-instruct',
        providerId: 'watsonx',
        responses: [
          () =>
            new ChatModelOutput(
              [
                new AssistantMessage('Candidate 1 answer', {}, 'choice_1'),
                new AssistantMessage('Candidate 2 answer', {}, 'choice_2'),
              ],
              { promptTokens: 14, completionTokens: 12, totalTokens: 26 },
              'stop'
            ),
        ],
      });

      await llm.create({
        messages: [new UserMessage('Give two options')],
        n: 2,
      });

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];
      expect(span.attributes[ATTR_GEN_AI_REQUEST_CHOICE_COUNT]).toBe(2);
      expect(span.attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'stop',
        'stop',
      ]);
      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_OUTPUT_MESSAGES] as string)
      ).toEqual([
        {
          role: 'assistant',
          parts: [{ type: 'text', content: 'Candidate 1 answer' }],
        },
        {
          role: 'assistant',
          parts: [{ type: 'text', content: 'Candidate 2 answer' }],
        },
      ]);
    });

    it('records per-candidate finish_reasons without leaking output content when captureContent is no_content on multi-choice (n > 1) responses', async () => {
      instrumentation.setConfig({ captureContent: 'no_content' });
      const llm = new MockChatModel({
        modelId: 'granite-3-8b-instruct',
        providerId: 'watsonx',
        responses: [
          () =>
            new ChatModelOutput(
              [
                new AssistantMessage('Candidate 1 secret', {}, 'choice_1'),
                new AssistantMessage('Candidate 2 secret', {}, 'choice_2'),
              ],
              { promptTokens: 14, completionTokens: 12, totalTokens: 26 },
              'stop'
            ),
        ],
      });

      await llm.create({
        messages: [new UserMessage('Give two options')],
        n: 2,
      });

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];
      expect(span.attributes[ATTR_GEN_AI_REQUEST_CHOICE_COUNT]).toBe(2);
      expect(span.attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'stop',
        'stop',
      ]);
      expect(span.attributes[ATTR_GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
    });

    it('coalesces split single-choice assistant message segments on non-streaming n=1 responses', async () => {
      instrumentation.setConfig({ captureContent: 'span_only' });
      const llm = new MockChatModel({
        modelId: 'granite-3-8b-instruct',
        providerId: 'watsonx',
        responses: [
          () =>
            new ChatModelOutput(
              [
                new AssistantMessage('Let me look that up.'),
                new AssistantMessage({
                  type: 'tool-call',
                  toolCallId: 'call_wx_1',
                  toolName: 'search_docs',
                  input: { q: 'beeai' },
                }),
              ],
              { promptTokens: 18, completionTokens: 10, totalTokens: 28 },
              'tool-calls'
            ),
        ],
      });

      const searchDocsTool = new DynamicTool({
        name: 'search_docs',
        description: 'Searches documentation',
        inputSchema: z.object({ q: z.string() }),
        handler: async () => new StringToolOutput('ok'),
      });

      await llm.create({
        messages: [new UserMessage('Search docs for beeai')],
        tools: [searchDocsTool],
      });

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];
      expect(
        JSON.parse(span.attributes[ATTR_GEN_AI_OUTPUT_MESSAGES] as string)
      ).toEqual([
        {
          role: 'assistant',
          parts: [
            { type: 'text', content: 'Let me look that up.' },
            {
              type: 'tool_call',
              id: 'call_wx_1',
              name: 'search_docs',
              arguments: { q: 'beeai' },
            },
          ],
        },
      ]);
    });

    it('handles multimodal blob parts, reasoning tokens, and cached tokens', async () => {
      instrumentation.setConfig({ captureContent: 'span_only' });
      const llm = new MockChatModel({
        modelId: 'gpt-4o',
        providerId: 'openai',
        responses: [
          () =>
            new ChatModelOutput(
              [
                new AssistantMessage([
                  {
                    type: 'reasoning',
                    text: 'Step-by-step reasoning',
                  } as unknown as AssistantMessage['content'][number],
                  { type: 'text', text: 'Final answer' },
                ]),
              ],
              {
                promptTokens: 50,
                completionTokens: 25,
                totalTokens: 75,
                reasoningTokens: 10,
                cachedPromptTokens: 20,
              } as bee.ChatModelUsage,
              'length'
            ),
        ],
      });

      await llm.create({
        messages: [
          new UserMessage([
            {
              type: 'image',
              image: 'data:image/png;base64,aGVsbG8=',
            },
            {
              type: 'file',
              data: Buffer.from([1, 2, 3]),
              mediaType: 'application/pdf',
            },
          ]),
          new ToolMessage({
            type: 'tool-result',
            toolCallId: 'call_1',
            toolName: 'calc',
            output: { type: 'json', value: { answer: 42 } },
          }),
        ],
        responseFormat: { type: 'object-json' },
      });

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];
      expect(span.attributes[ATTR_GEN_AI_OUTPUT_TYPE]).toBe(
        GEN_AI_OUTPUT_TYPE_VALUE_JSON
      );
      expect(span.attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'length',
      ]);
      expect(span.attributes[ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS]).toBe(
        10
      );
      expect(span.attributes[ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]).toBe(
        20
      );

      const inputMessages = JSON.parse(
        span.attributes[ATTR_GEN_AI_INPUT_MESSAGES] as string
      );
      expect(inputMessages).toHaveLength(2);
      expect(inputMessages[0].parts).toHaveLength(2);
      expect(inputMessages[0].parts[0].type).toBe('blob');
      expect(inputMessages[0].parts[0].modality).toBe('image');
      expect(inputMessages[0].parts[1].type).toBe('blob');
      expect(inputMessages[0].parts[1].modality).toBe('document');
      expect(inputMessages[1]).toEqual({
        role: 'tool',
        parts: [
          {
            type: 'tool_call_response',
            id: 'call_1',
            response: { answer: 42 },
          },
        ],
      });

      const outputMessages = JSON.parse(
        span.attributes[ATTR_GEN_AI_OUTPUT_MESSAGES] as string
      );
      expect(outputMessages[0].parts).toEqual([
        { type: 'reasoning', content: 'Step-by-step reasoning' },
        { type: 'text', content: 'Final answer' },
      ]);
    });

    it('validates base64 multimodal parts without duplicate Uint8Array copies and omits non-base64 strings', async () => {
      // Verify convertBeeAIMessage returns Buffer directly (a Uint8Array subclass)
      // without allocating a second TypedArray copy via `new Uint8Array(Buffer.from(...))`.
      const directConverted = convertBeeAIMessage(
        new UserMessage([
          {
            type: 'image',
            image: 'data:image/png;base64,aGVsbG8%3D',
          },
          {
            type: 'file',
            data: 'AQIDBA==',
            mediaType: 'application/pdf',
          },
        ])
      );
      expect(directConverted?.parts).toHaveLength(2);
      const imageBlob = directConverted?.parts[0] as {
        type: string;
        content: Uint8Array;
      };
      const fileBlob = directConverted?.parts[1] as {
        type: string;
        content: Uint8Array;
      };
      expect(Buffer.isBuffer(imageBlob.content)).toBe(true);
      expect(Array.from(imageBlob.content)).toEqual([104, 101, 108, 108, 111]);
      expect(Buffer.isBuffer(fileBlob.content)).toBe(true);
      expect(Array.from(fileBlob.content)).toEqual([1, 2, 3, 4]);

      // Verify end-to-end span serialization omits local file paths, relative paths,
      // and malformed base64 instead of emitting silently corrupted binary blobs.
      instrumentation.setConfig({ captureContent: 'span_only' });
      const llm = new MockChatModel({
        modelId: 'gpt-4o',
        providerId: 'openai',
      });

      await llm.create({
        messages: [
          new UserMessage([
            { type: 'text', text: 'Inspect valid and invalid attachments' },
            {
              type: 'file',
              data: '/var/data/quarterly-report.pdf',
              mediaType: 'application/pdf',
            },
            {
              type: 'image',
              image: './relative/chart.png',
              mediaType: 'image/png',
            },
            {
              type: 'image',
              image: 'data:image/png;base64,not-valid-base64!',
            },
            {
              type: 'image',
              image: 'data:image/png;base64,%ZZ',
            },
            {
              type: 'file',
              data: 'aGVsbG9=', // non-zero unused trailing bits
              mediaType: 'application/octet-stream',
            },
            {
              type: 'file',
              data: 'abcde', // invalid length % 4 === 1
              mediaType: 'application/octet-stream',
            },
            {
              type: 'file',
              data: 'AQIDBA', // valid unpadded base64 ([1, 2, 3, 4])
              mediaType: 'application/pdf',
            },
          ]),
        ],
      });

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const inputMessages = JSON.parse(
        spans[0].attributes[ATTR_GEN_AI_INPUT_MESSAGES] as string
      );
      expect(inputMessages).toEqual([
        {
          role: 'user',
          parts: [
            { type: 'text', content: 'Inspect valid and invalid attachments' },
            {
              type: 'blob',
              modality: 'document',
              content: 'AQIDBA==',
              mime_type: 'application/pdf',
            },
          ],
        },
      ]);
    });

    it('skips recording token usage on sequential local ChatModel cache hits', async () => {
      instrumentation.setConfig({ captureContent: 'span_only' });
      let providerCalls = 0;
      const llm = new MockChatModel({
        modelId: 'gpt-4o',
        providerId: 'openai',
        responses: [
          () => {
            providerCalls++;
            const msg = new AssistantMessage('Cached answer');
            (msg as { id?: string }).id = 'resp_cache_1';
            return new ChatModelOutput(
              [msg],
              { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
              'stop'
            );
          },
        ],
      });
      llm.config({ cache: new SlidingCache({ size: 10 }) });

      const first = await llm.create({
        messages: [new UserMessage('Repeat me')],
      });
      const second = await llm.create({
        messages: [new UserMessage('Repeat me')],
      });

      expect(providerCalls).toBe(1);
      expect(first.getTextContent()).toBe('Cached answer');
      expect(second.getTextContent()).toBe('Cached answer');

      const spans = getTestSpans();
      expect(spans).toHaveLength(2);
      expect(spans[0].attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS]).toBe(12);
      expect(spans[0].attributes[ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(8);
      expect(
        spans[1].attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS]
      ).toBeUndefined();
      expect(
        spans[1].attributes[ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]
      ).toBeUndefined();
      // Other response metadata and content are still captured on cache hits.
      expect(spans[1].attributes[ATTR_GEN_AI_RESPONSE_ID]).toBe('resp_cache_1');
      expect(spans[1].attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'stop',
      ]);
      expect(
        JSON.parse(spans[1].attributes[ATTR_GEN_AI_OUTPUT_MESSAGES] as string)
      ).toEqual([
        {
          role: 'assistant',
          parts: [{ type: 'text', content: 'Cached answer' }],
        },
      ]);

      const collectTokenSums = async () => {
        const { resourceMetrics } = await getMetricReader().collect();
        const metrics = resourceMetrics.scopeMetrics[0]?.metrics ?? [];
        const counterSum = (name: string) =>
          (metrics.find(m => m.descriptor.name === name)?.dataPoints ?? [])
            .map(dp => (typeof dp.value === 'number' ? dp.value : 0))
            .reduce((acc, v) => acc + v, 0);
        const histSum = (name: string) =>
          (metrics.find(m => m.descriptor.name === name)?.dataPoints ?? [])
            .map(dp =>
              typeof dp.value === 'object' &&
              dp.value !== null &&
              'sum' in dp.value &&
              typeof dp.value.sum === 'number'
                ? dp.value.sum
                : 0
            )
            .reduce((acc, v) => acc + v, 0);
        return {
          usageIn: counterSum(
            METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS
          ),
          usageOut: counterSum(
            METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS
          ),
          opIn: histSum(METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS),
          opOut: histSum(
            METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS
          ),
        };
      };

      expect(await collectTokenSums()).toEqual({
        usageIn: 12,
        usageOut: 8,
        opIn: 12,
        opOut: 8,
      });

      // A subsequent distinct prompt (cache miss) still records tokens normally.
      await llm.create({ messages: [new UserMessage('Different prompt')] });
      expect(providerCalls).toBe(2);
      expect(await collectTokenSums()).toEqual({
        usageIn: 24,
        usageOut: 16,
        opIn: 24,
        opOut: 16,
      });
    });

    it('avoids double-counting on concurrent in-flight cache deduplication and shared lazy Run re-execution', async () => {
      let providerCalls = 0;
      let signalEntered: (() => void) | undefined;
      let releaseProvider: (() => void) | undefined;
      const createBarrier = () => {
        const entered = new Promise<void>(resolve => {
          signalEntered = resolve;
        });
        const gate = new Promise<void>(resolve => {
          releaseProvider = resolve;
        });
        return { entered, gate };
      };
      let currentGate = Promise.resolve();

      const llm = new MockChatModel({
        modelId: 'gpt-4o',
        providerId: 'openai',
        responses: [
          async () => {
            providerCalls++;
            signalEntered?.();
            await currentGate;
            return new ChatModelOutput(
              [new AssistantMessage('Deduplicated reply')],
              { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
              'stop'
            );
          },
        ],
      });
      llm.config({ cache: new UnconstrainedCache() });

      // 1. Concurrent re-awaiting of the same cold Run (shares `effectiveInput`):
      // Call 2 joins Call 1's in-flight cache Task and wakes up before Call 1 finishes `onSuccess`.
      const barrier1 = createBarrier();
      currentGate = barrier1.gate;
      const sharedRun = llm.create({
        messages: [new UserMessage('Shared concurrent prompt')],
      });
      const sharedFirst = sharedRun.then(res => res);
      await barrier1.entered;
      const sharedSecond = sharedRun.then(res => res);
      await new Promise(resolve => setImmediate(resolve));
      releaseProvider?.();
      await Promise.all([sharedFirst, sharedSecond]);

      // 2. Separate concurrent requests with identical input deduplicate via cache Task.
      const barrier2 = createBarrier();
      currentGate = barrier2.gate;
      const separateFirst = llm
        .create({ messages: [new UserMessage('Separate concurrent')] })
        .then(res => res);
      await barrier2.entered;
      const separateSecond = llm
        .create({ messages: [new UserMessage('Separate concurrent')] })
        .then(res => res);
      await new Promise(resolve => setImmediate(resolve));
      releaseProvider?.();
      await Promise.all([separateFirst, separateSecond]);

      expect(providerCalls).toBe(2);

      const spans = getTestSpans();
      expect(spans).toHaveLength(4);
      const recordedSpans = spans.filter(
        s => s.attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS] !== undefined
      );
      const cachedSpans = spans.filter(
        s => s.attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS] === undefined
      );
      expect(recordedSpans).toHaveLength(2);
      expect(cachedSpans).toHaveLength(2);

      const { resourceMetrics } = await getMetricReader().collect();
      const metrics = resourceMetrics.scopeMetrics[0]?.metrics ?? [];
      const sumCounter = (name: string) =>
        (metrics.find(m => m.descriptor.name === name)?.dataPoints ?? [])
          .map(dp => (typeof dp.value === 'number' ? dp.value : 0))
          .reduce((acc, v) => acc + v, 0);

      expect(
        sumCounter(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS)
      ).toBe(24);
      expect(
        sumCounter(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS)
      ).toBe(16);
    });

    it('skips recording token usage on streaming local cache hits', async () => {
      const chunk1 = new ChatModelOutput([new AssistantMessage('Hello ')]);
      const chunk2 = new ChatModelOutput(
        [new AssistantMessage('cached stream!')],
        { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        'stop'
      );
      const llm = new MockChatModel({
        modelId: 'llama3.1',
        providerId: 'ollama',
        streamChunks: [chunk1, chunk2],
      });
      llm.config({ cache: new SlidingCache({ size: 10 }) });

      const first = await llm.create({
        messages: [new UserMessage('Stream once')],
        stream: true,
      });
      const second = await llm.create({
        messages: [new UserMessage('Stream once')],
        stream: true,
      });

      expect(first.getTextContent()).toBe('Hello cached stream!');
      expect(second.getTextContent()).toBe('Hello cached stream!');

      const spans = getTestSpans();
      expect(spans).toHaveLength(2);
      expect(spans[0].attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS]).toBe(10);
      expect(spans[0].attributes[ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(5);
      expect(
        spans[1].attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS]
      ).toBeUndefined();
      expect(
        spans[1].attributes[ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]
      ).toBeUndefined();
      expect(spans[1].attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'stop',
      ]);

      const { resourceMetrics } = await getMetricReader().collect();
      const metrics = resourceMetrics.scopeMetrics[0]?.metrics ?? [];
      const sumCounter = (name: string) =>
        (metrics.find(m => m.descriptor.name === name)?.dataPoints ?? [])
          .map(dp => (typeof dp.value === 'number' ? dp.value : 0))
          .reduce((acc, v) => acc + v, 0);
      expect(
        sumCounter(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS)
      ).toBe(10);
      expect(
        sumCounter(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS)
      ).toBe(5);
    });

    it('detects sequential cache hits even without an active async OTel ContextManager and unpatches createCacheAccessor on disable', async () => {
      const llm = new MockChatModel({
        modelId: 'gpt-4o',
        providerId: 'openai',
      });
      llm.config({ cache: new SlidingCache({ size: 10 }) });

      // Simulate a minimal setup using NoopContextManager (e.g. TracerProvider without NodeSDK).
      context.disable();
      try {
        await llm.create({ messages: [new UserMessage('Noop ctx cached')] });
        await llm.create({ messages: [new UserMessage('Noop ctx cached')] });
      } finally {
        context.setGlobalContextManager(
          new AsyncLocalStorageContextManager().enable()
        );
      }

      const spans = getTestSpans();
      expect(spans).toHaveLength(2);
      expect(spans[0].attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS]).toBe(12);
      expect(spans[0].attributes[ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(8);
      expect(
        spans[1].attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS]
      ).toBeUndefined();
      expect(
        spans[1].attributes[ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]
      ).toBeUndefined();

      const proto = ChatModel.prototype as unknown as Record<string, unknown>;
      const patchedAccessor = proto.createCacheAccessor;
      instrumentation.disable();
      expect(proto.createCacheAccessor).not.toBe(patchedAccessor);
    });

    it('triggers zero BeeAI deprecation warnings when extracting tool calls and tool results', async () => {
      instrumentation.setConfig({ captureMessageContent: 'span_only' });
      const warnSpy = sinon.spy(Logger.root, 'warn');

      const llm = new MockChatModel({
        modelId: 'gpt-4o',
        providerId: 'openai',
        responses: [
          () =>
            new ChatModelOutput(
              [
                new AssistantMessage({
                  type: 'tool-call',
                  toolCallId: 'call_clean_1',
                  toolName: 'search',
                  input: { query: 'otel' },
                }),
              ],
              { promptTokens: 15, completionTokens: 6, totalTokens: 21 },
              'tool-calls'
            ),
        ],
      });

      const searchTool = new DynamicTool({
        name: 'search',
        description: 'Searches docs',
        inputSchema: z.object({ query: z.string() }),
        handler: async () => new StringToolOutput('ok'),
      });

      await llm.create({
        messages: [
          new UserMessage('Search otel'),
          new AssistantMessage({
            type: 'tool-call',
            toolCallId: 'call_prev_1',
            toolName: 'search',
            input: { query: 'prev' },
          }),
          new ToolMessage({
            type: 'tool-result',
            toolCallId: 'call_prev_1',
            toolName: 'search',
            output: { type: 'text', value: 'previous result' },
          }),
        ],
        tools: [searchTool],
      });

      expect(warnSpy.called).toBe(false);
      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      expect(
        JSON.parse(spans[0].attributes[ATTR_GEN_AI_OUTPUT_MESSAGES] as string)
      ).toEqual([
        {
          role: 'assistant',
          parts: [
            {
              type: 'tool_call',
              id: 'call_clean_1',
              name: 'search',
              arguments: { query: 'otel' },
            },
          ],
        },
      ]);
    });

    it('handles EmptyChatModelResponseError, internal retries, and ChatModel middlewares', async () => {
      const emptyOnlyLlm = new MockChatModel({
        modelId: 'gpt-4o',
        providerId: 'openai',
        responses: [() => new ChatModelOutput([])],
      });

      await expect(
        emptyOnlyLlm.create({
          messages: [new UserMessage('Empty reply')],
          maxRetries: 0,
        })
      ).rejects.toThrow();

      let spans = getTestSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0].status.code).toBe(SpanStatusCode.ERROR);
      expect(spans[0].attributes[ATTR_ERROR_TYPE]).toBe(
        'EmptyChatModelResponseError'
      );

      let middlewareInvoked = false;
      const recoveringLlm = new MockChatModel({
        modelId: 'gpt-4o',
        providerId: 'openai',
        responses: [
          () => new ChatModelOutput([]),
          () =>
            new ChatModelOutput(
              [new AssistantMessage('Recovered reply')],
              { promptTokens: 14, completionTokens: 6, totalTokens: 20 },
              'stop'
            ),
        ],
      });
      recoveringLlm.middlewares.push(ctx => {
        ctx.emitter.on('start', () => {
          middlewareInvoked = true;
        });
      });

      const recovered = await recoveringLlm.create({
        messages: [new UserMessage('Retry empty reply')],
        maxRetries: 1,
      });
      expect(recovered.getTextContent()).toBe('Recovered reply');
      expect(middlewareInvoked).toBe(true);

      spans = getTestSpans();
      expect(spans).toHaveLength(2);
      expect(spans[1].status.code).not.toBe(SpanStatusCode.ERROR);
      expect(spans[1].attributes[ATTR_GEN_AI_USAGE_INPUT_TOKENS]).toBe(14);
      expect(spans[1].attributes[ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(6);
      expect(spans[1].attributes[ATTR_GEN_AI_RESPONSE_FINISH_REASONS]).toEqual([
        'stop',
      ]);
    });
  });
});

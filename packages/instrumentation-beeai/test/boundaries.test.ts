/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { context, trace } from '@opentelemetry/api';
import { getTestSpans } from '@opentelemetry/contrib-test-utils';
import { GEN_AI_OPERATION_NAME_VALUE_INVOKE_AGENT } from '@opentelemetry/genai-util';
// BeeAI's built-in LangChain adapters (`LangChainChatModel`, `LangChainTool`)
// require `@langchain/core` (`toBeeAIMessages()` checks `instanceof AIMessage`).
import { AIMessage } from '@langchain/core/messages';
import { expect } from 'expect';
import * as sinon from 'sinon';

import { ACPAgent } from 'beeai-framework/adapters/acp/agents/agent';
import { BaseAgent } from 'beeai-framework/agents/base';
import { LangChainChatModel } from 'beeai-framework/adapters/langchain/backend/chat';
import { LangChainEmbeddingModel } from 'beeai-framework/adapters/langchain/backend/embedding';
import { LangChainTool } from 'beeai-framework/adapters/langchain/tools';
import { AssistantMessage, UserMessage } from 'beeai-framework/backend/message';
import { Emitter } from 'beeai-framework/emitter/emitter';
import { UnconstrainedMemory } from 'beeai-framework/memory/unconstrainedMemory';
import {
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_REQUEST_MODEL,
  METRIC_GEN_AI_INVOKE_AGENT_INFERENCE_CALLS,
  METRIC_GEN_AI_INVOKE_AGENT_TOOL_CALLS,
  setupBeeAITestSuite,
} from './helpers';

describe('BeeAIInstrumentation - Adapter and boundary ownership', () => {
  const { getMetricReader } = setupBeeAITestSuite();

  // `beeai-framework` ships first-party LangChain adapters (`LangChainChatModel`,
  // `LangChainEmbeddingModel`, `LangChainTool`) that extend BeeAI's base classes
  // and delegate directly to `@langchain/core`. Because this instrumentation
  // patches those base prototypes, it explicitly skips emitting spans/metrics for
  // LangChain adapters so `@opentelemetry/instrumentation-langchain` (or provider
  // SDK instrumentations) owns them without duplicate spans or non-standard
  // `gen_ai.provider.name: "langchain"` telemetry, while still propagating parent
  // context and attributing call counts to any enclosing BeeAI agent.
  describe('LangChain adapter boundary ownership', () => {
    it('skips duplicate BeeAI spans and metrics on LangChainTool, LangChainChatModel, and LangChainEmbeddingModel while propagating parent context', async () => {
      const tracer = trace.getTracer('test-app');
      const parentSpan = tracer.startSpan('app-request');
      const parentCtx = trace.setSpan(context.active(), parentSpan);

      let seenToolSpanId: string | undefined;
      let seenChatSpanId: string | undefined;
      let seenEmbSpanId: string | undefined;

      const mockLcTool = {
        name: 'lc_search',
        description: 'LangChain delegated search tool',
        schema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
        metadata: {},
        invoke: async (arg: { query: string }) => {
          seenToolSpanId = trace
            .getSpan(context.active())
            ?.spanContext().spanId;
          return { hit: arg.query };
        },
      };
      const beeLcTool = new LangChainTool({
        tool: mockLcTool as unknown as ConstructorParameters<
          typeof LangChainTool
        >[0]['tool'],
      });

      const mockLcChat = {
        model: 'gpt-4o-mini',
        _modelType: () => 'base_chat_model',
        invoke: async () => {
          seenChatSpanId = trace
            .getSpan(context.active())
            ?.spanContext().spanId;
          return new AIMessage({
            content: 'Delegated chat reply',
            usage_metadata: {
              input_tokens: 11,
              output_tokens: 7,
              total_tokens: 18,
            },
            response_metadata: { stop_sequence: 'stop' },
          });
        },
      };
      const beeLcChat = new LangChainChatModel(
        mockLcChat as unknown as ConstructorParameters<
          typeof LangChainChatModel
        >[0]
      );

      const mockLcEmbedding = {
        embedDocuments: async (values: string[]) => {
          seenEmbSpanId = trace.getSpan(context.active())?.spanContext().spanId;
          return values.map(() => [0.25, 0.5, 0.75]);
        },
      };
      const beeLcEmbedding = new LangChainEmbeddingModel(
        mockLcEmbedding as unknown as ConstructorParameters<
          typeof LangChainEmbeddingModel
        >[0]
      );

      // Build lazy Runs inside parentCtx and await them outside parentCtx to verify
      // passthrough parent context propagation into delegated calls.
      const [toolRun, chatRun, embRun] = context.with(
        parentCtx,
        () =>
          [
            beeLcTool.run({ query: 'otel' }),
            beeLcChat.create({ messages: [new UserMessage('Hello')] }),
            beeLcEmbedding.create({ values: ['embed-me'] }),
          ] as const
      );

      const toolOut = await toolRun;
      const chatOut = await chatRun;
      const embOut = await embRun;
      parentSpan.end();

      expect(toolOut.result).toEqual({ hit: 'otel' });
      expect(chatOut.getTextContent()).toBe('Delegated chat reply');
      expect(embOut.embeddings).toEqual([[0.25, 0.5, 0.75]]);

      const expectedParentId = parentSpan.spanContext().spanId;
      expect(seenToolSpanId).toBe(expectedParentId);
      expect(seenChatSpanId).toBe(expectedParentId);
      expect(seenEmbSpanId).toBe(expectedParentId);

      // Only the caller's `app-request` span should be emitted — zero BeeAI spans!
      const beeSpans = getTestSpans().filter(
        s =>
          s.instrumentationScope.name === '@opentelemetry/instrumentation-beeai'
      );
      expect(beeSpans).toHaveLength(0);

      const collected = await getMetricReader().collect();
      expect(collected.resourceMetrics.scopeMetrics).toHaveLength(0);
    });

    it('attributes call counts and parent context to an enclosing BeeAI agent without emitting duplicate child spans', async () => {
      let delegatedChatParentId: string | undefined;
      let delegatedToolParentId: string | undefined;

      const mockLcChat = {
        model: 'gpt-4o-mini',
        _modelType: () => 'base_chat_model',
        invoke: async () => {
          delegatedChatParentId = trace
            .getSpan(context.active())
            ?.spanContext().spanId;
          return new AIMessage({
            content: 'Agent reply via LangChain LLM',
            usage_metadata: {
              input_tokens: 9,
              output_tokens: 4,
              total_tokens: 13,
            },
            response_metadata: { stop_sequence: 'stop' },
          });
        },
      };
      const beeLcChat = new LangChainChatModel(
        mockLcChat as unknown as ConstructorParameters<
          typeof LangChainChatModel
        >[0]
      );

      const mockLcTool = {
        name: 'lc_calc',
        description: 'LangChain calculator',
        schema: {
          type: 'object',
          properties: { x: { type: 'number' } },
          required: ['x'],
          additionalProperties: false,
        },
        metadata: {},
        invoke: async (arg: { x: number }) => {
          delegatedToolParentId = trace
            .getSpan(context.active())
            ?.spanContext().spanId;
          return { doubled: arg.x * 2 };
        },
      };
      const beeLcTool = new LangChainTool({
        tool: mockLcTool as unknown as ConstructorParameters<
          typeof LangChainTool
        >[0]['tool'],
      });

      class DelegatingAgent extends BaseAgent<
        { prompt: string | null },
        { result: AssistantMessage }
      > {
        public emitter = Emitter.root.child({
          namespace: ['agent', 'delegating'],
          creator: this,
        });
        public memory = new UnconstrainedMemory();
        protected readonly input = { llm: beeLcChat };

        override get meta() {
          return {
            name: 'DelegatingAssistant',
            description: 'Uses LangChain adapters',
            tools: [],
          };
        }

        protected async _run(input: { prompt: string | null }) {
          await beeLcTool.run({ x: 21 });
          const chatRes = await beeLcChat.create({
            messages: [new UserMessage(input.prompt ?? 'hi')],
          });
          const answer = new AssistantMessage(chatRes.getTextContent());
          return { result: answer };
        }

        override createSnapshot() {
          return {
            ...super.createSnapshot(),
            emitter: this.emitter,
            memory: this.memory,
          };
        }

        override loadSnapshot() {}
      }

      const agent = new DelegatingAgent();
      const out = await agent.run({ prompt: 'compute' });
      expect(out.result.text).toBe('Agent reply via LangChain LLM');

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      const agentSpan = spans[0];
      expect(agentSpan.name).toBe('invoke_agent DelegatingAssistant');
      expect(agentSpan.attributes[ATTR_GEN_AI_OPERATION_NAME]).toBe(
        GEN_AI_OPERATION_NAME_VALUE_INVOKE_AGENT
      );
      // Extracts `lcLLM.model` ('gpt-4o-mini') rather than LangChain's internal 'base_chat_model' tag.
      expect(agentSpan.attributes[ATTR_GEN_AI_REQUEST_MODEL]).toBe(
        'gpt-4o-mini'
      );

      // Both delegated calls received the enclosing BeeAI agent span as active context.
      expect(delegatedChatParentId).toBe(agentSpan.spanContext().spanId);
      expect(delegatedToolParentId).toBe(agentSpan.spanContext().spanId);

      // Enclosing agent call-count metrics still recorded 1 inference call and 1 tool call.
      const collected = await getMetricReader().collect();
      const metrics = collected.resourceMetrics.scopeMetrics[0]?.metrics ?? [];
      const inferenceCallsMetric = metrics.find(
        m => m.descriptor.name === METRIC_GEN_AI_INVOKE_AGENT_INFERENCE_CALLS
      );
      const toolCallsMetric = metrics.find(
        m => m.descriptor.name === METRIC_GEN_AI_INVOKE_AGENT_TOOL_CALLS
      );
      expect(
        (inferenceCallsMetric?.dataPoints[0]?.value as { sum?: number })?.sum
      ).toBe(1);
      expect(
        (toolCallsMetric?.dataPoints[0]?.value as { sum?: number })?.sum
      ).toBe(1);
    });
  });

  describe('Remote-protocol agent opt-out (ACPAgent, A2AAgent)', () => {
    it('skips local INTERNAL agent spans and metrics on ACPAgent while preserving caller context', async () => {
      const acpAgent = new ACPAgent({
        agentName: 'weather-acp-agent',
        url: 'http://127.0.0.1:8080',
        memory: new UnconstrainedMemory(),
      });

      const acpInternal = acpAgent as unknown as {
        client: { stream: (...args: unknown[]) => AsyncGenerator<unknown> };
        isRunning: boolean;
      };
      let observedParentSpanId: string | undefined;
      sinon.stub(acpInternal.client, 'stream').callsFake(async function* () {
        observedParentSpanId = trace.getActiveSpan()?.spanContext().spanId;
        yield {
          event: 'message',
          id: '1',
          data: JSON.stringify({
            type: 'run.completed',
            run: {
              output: [{ parts: [{ content: 'Sunny, 72F' }] }],
            },
          }),
        };
      });

      const appTracer = trace.getTracer('app-test');
      let callerSpanId: string | undefined;
      const out = await appTracer.startActiveSpan('caller-op', async span => {
        callerSpanId = span.spanContext().spanId;
        try {
          return await acpAgent.run({ input: 'Weather in SF?' });
        } finally {
          span.end();
        }
      });

      expect(out.result.text).toBe('Sunny, 72F');
      expect(observedParentSpanId).toBe(callerSpanId);

      // Only the caller span should be emitted — no bogus INTERNAL invoke_agent span.
      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0].name).toBe('caller-op');

      // Also verify synchronous BaseAgent error path (`isRunning = true`) is skipped.
      acpInternal.isRunning = true;
      expect(() => acpAgent.run({ input: 'concurrent' })).toThrow(
        /already running/i
      );
      expect(getTestSpans()).toHaveLength(1);

      const collected = await getMetricReader().collect();
      const metrics = collected.resourceMetrics.scopeMetrics[0]?.metrics ?? [];
      expect(metrics).toHaveLength(0);
    });

    it('skips local INTERNAL agent spans and metrics on A2A emitter namespace while preserving caller context', async () => {
      // Avoids importing optional peer dep `@a2a-js/sdk` while verifying the
      // `['a2a', 'agent', ...]` emitter namespace opt-out even when the class
      // name does not match `A2AAgent`.
      let observedParentSpanId: string | undefined;

      class StubA2AAgent extends BaseAgent<
        { input: string },
        { result: AssistantMessage }
      > {
        public emitter = Emitter.root.child({
          namespace: ['a2a', 'agent', 'weatherAgent'],
          creator: this,
        });
        public memory = new UnconstrainedMemory();

        protected async _run() {
          observedParentSpanId = trace.getActiveSpan()?.spanContext().spanId;
          return { result: new AssistantMessage('Clear, 68F') };
        }

        override loadSnapshot() {}
      }

      const a2aAgent = new StubA2AAgent();
      const appTracer = trace.getTracer('app-test');
      let callerSpanId: string | undefined;
      const out = await appTracer.startActiveSpan('caller-op', async span => {
        callerSpanId = span.spanContext().spanId;
        try {
          return await a2aAgent.run({ input: 'Weather in NYC?' });
        } finally {
          span.end();
        }
      });

      expect(out.result.text).toBe('Clear, 68F');
      expect(observedParentSpanId).toBe(callerSpanId);

      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0].name).toBe('caller-op');

      (a2aAgent as unknown as { isRunning: boolean }).isRunning = true;
      expect(() => a2aAgent.run({ input: 'concurrent' })).toThrow(
        /already running/i
      );
      expect(getTestSpans()).toHaveLength(1);

      const collected = await getMetricReader().collect();
      const metrics = collected.resourceMetrics.scopeMetrics[0]?.metrics ?? [];
      expect(metrics).toHaveLength(0);
    });

    it('falls back to ACPAgent and A2AAgent constructor shape when emitter namespace differs, without skipping unrelated local agents', async () => {
      // Real ACPAgent whose emitter namespace was customized should still opt out
      // via the constructor + `input.url` + `client` fallback.
      const acpAgent = new ACPAgent({
        agentName: 'custom-emitter-acp',
        url: 'http://127.0.0.1:8080',
        memory: new UnconstrainedMemory(),
      });
      const acpInternal = acpAgent as unknown as {
        emitter: Emitter<unknown>;
        client: { stream: (...args: unknown[]) => AsyncGenerator<unknown> };
      };
      acpInternal.emitter = Emitter.root.child({
        namespace: ['custom', 'acp'],
        creator: acpAgent,
      });
      sinon.stub(acpInternal.client, 'stream').callsFake(async function* () {
        yield {
          event: 'message',
          id: '1',
          data: JSON.stringify({
            type: 'run.completed',
            run: {
              output: [{ parts: [{ content: 'ACP fallback ok' }] }],
            },
          }),
        };
      });

      const acpOut = await acpAgent.run({ input: 'ping' });
      expect(acpOut.result.text).toBe('ACP fallback ok');

      // A2AAgent accepts either `url` or `agentCard` inputs; both should opt out
      // via the constructor fallback when emitter namespace differs.
      class A2AAgent extends BaseAgent<
        { input: string },
        { result: AssistantMessage }
      > {
        public emitter = Emitter.root.child({
          namespace: ['custom', 'agent'],
          creator: this,
        });
        public memory = new UnconstrainedMemory();

        constructor(
          protected readonly input?: {
            url?: string;
            agentCard?: { name: string };
          }
        ) {
          super();
        }

        protected async _run() {
          return { result: new AssistantMessage('A2A fallback ok') };
        }

        override loadSnapshot() {}
      }

      await new A2AAgent({ url: 'http://127.0.0.1:9000' }).run({
        input: 'via url',
      });
      await new A2AAgent({ agentCard: { name: 'weather' } }).run({
        input: 'via card',
      });
      expect(getTestSpans()).toHaveLength(0);

      // Local agents that merely share the `ACPAgent` or `A2AAgent` class name
      // without remote adapter fields must still be instrumented.
      await new A2AAgent().run({ input: 'local a2a name collision' });

      const LocalNamedACPAgent = class ACPAgent extends BaseAgent<
        { prompt: string },
        { result: AssistantMessage }
      > {
        public emitter = Emitter.root.child({
          namespace: ['custom', 'agent'],
          creator: this,
        });
        public memory = new UnconstrainedMemory();

        protected async _run() {
          return { result: new AssistantMessage('local acp') };
        }

        override loadSnapshot() {}
      };
      await new LocalNamedACPAgent().run({
        prompt: 'local acp name collision',
      });

      const spans = getTestSpans();
      expect(spans).toHaveLength(2);
      expect(spans.map(s => s.name)).toEqual([
        'invoke_agent A2AAgent',
        'invoke_agent ACPAgent',
      ]);
    });
  });
});

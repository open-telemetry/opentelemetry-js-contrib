/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { instrumentation } from './load-instrumentation';
import * as assert from 'node:assert/strict';
import {
  context,
  diag,
  metrics,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { hrTimeToSeconds, suppressTracing } from '@opentelemetry/core';
import {
  getTestSpans,
  resetMemoryExporter,
  TestMetricReader,
} from '@opentelemetry/contrib-test-utils';
import { DataPointType, MeterProvider } from '@opentelemetry/sdk-metrics';
import {
  InMemorySpanExporter,
  SamplingDecision,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import {
  Annotation,
  Command,
  getConfig,
  interrupt,
  MemorySaver,
  REMOVE_ALL_MESSAGES,
  StateGraph,
  START,
  END,
} from '@langchain/langgraph';
import { createReactAgent } from '@langchain/langgraph/prebuilt';
import {
  AIMessage,
  AIMessageChunk,
  HumanMessage,
  RemoveMessage,
  type BaseMessage,
} from '@langchain/core/messages';
import type { BaseLanguageModelInput } from '@langchain/core/language_models/base';
import { CallbackManager } from '@langchain/core/callbacks/manager';
import { DynamicTool } from '@langchain/core/tools';
import {
  Runnable,
  RunnableLambda,
  RunnableSequence,
  type RunnableConfig,
} from '@langchain/core/runnables';
import { Pregel } from '@langchain/langgraph/pregel';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import * as sinon from 'sinon';
import { FakeChatModel } from '@langchain/core/utils/testing';
import {
  createAgent,
  createMiddleware,
  providerStrategy,
  toolStrategy,
} from 'langchain';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import * as content from '../src/content';
import { addGraphCallbacks, getGraphContext } from '../src/graph-callbacks';

const State = Annotation.Root({
  messages: Annotation<Array<HumanMessage | AIMessage>>,
  privateState: Annotation<string>,
});

function graph(name = 'test_graph') {
  return new StateGraph(State)
    .addNode('respond', async () => ({
      messages: [new AIMessage('graph result')],
    }))
    .addEdge(START, 'respond')
    .addEdge('respond', END)
    .compile({ name });
}

function input() {
  return {
    messages: [new HumanMessage('hello')],
    privateState: 'not message content',
  };
}

function reply(
  text: string,
  tokens: [number, number],
  finishReason: string,
  toolCall?: { name: string; args: Record<string, unknown> }
) {
  return new AIMessage({
    content: text,
    tool_calls: toolCall && [{ ...toolCall, id: 'call-1' }],
    usage_metadata: {
      input_tokens: tokens[0],
      output_tokens: tokens[1],
      total_tokens: tokens[0] + tokens[1],
    },
    response_metadata: { finish_reason: finishReason },
  });
}

function chatModel(respond: (history: BaseMessage[]) => AIMessage) {
  return new (class extends FakeChatModel {
    override bindTools() {
      return this;
    }
    override async _generate(history: BaseMessage[]) {
      return { generations: [{ text: '', message: respond(history) }] };
    }
  })({});
}

describe('LangChain donated graph callbacks', () => {
  let reader: TestMetricReader;
  let meter: MeterProvider;
  beforeEach(() => {
    reader = new TestMetricReader();
    meter = new MeterProvider({ readers: [reader] });
    instrumentation.setMeterProvider(meter);
    instrumentation.setConfig({ captureContent: 'no_content' });
    instrumentation.enable();
    resetMemoryExporter();
  });
  afterEach(async () => {
    instrumentation.disable();
    sinon.restore();
    instrumentation.setTracerProvider(trace.getTracerProvider());
    instrumentation.setMeterProvider(metrics.getMeterProvider());
    await meter.shutdown();
  });

  for (const method of ['invoke', 'stream'] as const) {
    for (const capture of ['no_content', 'span_only'] as const) {
      it(`uses graph start/end callbacks for ${method} (capture=${capture})`, async () => {
        instrumentation.setConfig({ captureContent: capture });
        const operation = graph();
        if (method === 'invoke') {
          const output = await operation.invoke(input(), {
            configurable: { thread_id: 'conversation-1' },
          });
          assert.equal(output.messages[0].content, 'graph result');
        } else {
          const chunks: unknown[] = [];
          for await (const chunk of await operation.stream(input(), {
            configurable: { thread_id: 'conversation-1' },
          }))
            chunks.push(chunk);
          assert.equal(chunks.length, 1);
        }
        const spans = getTestSpans();
        assert.equal(
          spans.length,
          1,
          'only the graph, not internal chain/node spans'
        );
        const [span] = spans;
        assert.equal(span.name, 'invoke_workflow test_graph');
        assert.equal(span.kind, SpanKind.INTERNAL);
        assert.deepEqual(span.status, { code: SpanStatusCode.UNSET });
        assert.equal(
          span.attributes['gen_ai.operation.name'],
          'invoke_workflow'
        );
        assert.equal(span.attributes['gen_ai.agent.name'], 'test_graph');
        assert.equal(span.attributes['gen_ai.workflow.name'], undefined);
        assert.equal(
          span.attributes['gen_ai.conversation.id'],
          'conversation-1'
        );
        assert.equal(
          span.attributes['gen_ai.input.messages'],
          capture === 'span_only'
            ? JSON.stringify([
                { role: 'user', parts: [{ type: 'text', content: 'hello' }] },
              ])
            : undefined
        );
        assert.equal(
          span.attributes['gen_ai.output.messages'],
          capture === 'span_only'
            ? JSON.stringify([
                {
                  role: 'assistant',
                  parts: [{ type: 'text', content: 'graph result' }],
                },
              ])
            : undefined
        );
        assert.ok(
          !JSON.stringify(span.attributes).includes('not message content')
        );
        const collection = await reader.collect();
        assert.ok(span.instrumentationScope.schemaUrl);
        assert.deepEqual(
          collection.resourceMetrics.scopeMetrics.map(s => s.scope),
          [span.instrumentationScope]
        );
        const recorded = collection.resourceMetrics.scopeMetrics.flatMap(
          s => s.metrics
        );
        assert.equal(recorded.length, 1);
        assert.equal(
          recorded[0].descriptor.name,
          'gen_ai.invoke_agent.duration'
        );
        assert.ok(recorded[0].dataPointType === DataPointType.HISTOGRAM);
        assert.equal(recorded[0].dataPoints[0].value.count, 1);
        assert.equal(
          recorded[0].dataPoints[0].value.sum,
          hrTimeToSeconds(span.duration)
        );
        assert.deepEqual(recorded[0].dataPoints[0].attributes, {
          'gen_ai.operation.name': 'invoke_workflow',
          'gen_ai.agent.name': 'test_graph',
        });
      });
    }
  }

  for (const capture of ['no_content', 'span_only'] as const) {
    for (const fails of [false, true]) {
      it(`keeps original graph input on the finished span (capture=${capture}, fails=${fails})`, async () => {
        const shouldSample = sinon.stub().returns({
          decision: SamplingDecision.RECORD_AND_SAMPLED,
        });
        const exporter = new InMemorySpanExporter();
        const provider = new TracerProvider({
          sampler: { shouldSample, toString: () => 'graph-input-sampler' },
          spanProcessors: [new SimpleSpanProcessor({ exporter })],
        });
        const parse = sinon.spy(content, 'snapshotInputMessages');
        const payload = input();
        const failure = new TypeError('synthetic failure');
        const operation = new StateGraph(State)
          .addNode('step', state => {
            state.messages[0].content = 'changed during execution';
            if (fails) throw failure;
            return { messages: [new AIMessage('result')] };
          })
          .addEdge(START, 'step')
          .addEdge('step', END)
          .compile({ name: 'input-snapshot' });
        instrumentation.setTracerProvider(provider);
        instrumentation.setConfig({ captureContent: capture });
        try {
          if (fails) {
            await assert.rejects(
              operation.invoke(payload),
              error => error === failure
            );
          } else {
            await operation.invoke(payload);
          }
          assert.equal(payload.messages[0].content, 'changed during execution');
          const expected =
            capture === 'span_only'
              ? JSON.stringify([
                  { role: 'user', parts: [{ type: 'text', content: 'hello' }] },
                ])
              : undefined;
          const spans = exporter.getFinishedSpans();
          assert.equal(spans.length, 1);
          assert.equal(spans[0].attributes['gen_ai.input.messages'], expected);
          assert.equal(shouldSample.callCount, 1);
          assert.equal(
            shouldSample.firstCall.args[4]['gen_ai.input.messages'],
            undefined
          );
          assert.equal(
            parse.getCalls().filter(call => call.args[0] === payload).length,
            capture === 'span_only' ? 1 : 0
          );
        } finally {
          instrumentation.setTracerProvider(trace.getTracerProvider());
          await provider.shutdown();
        }
      });
    }
  }

  it('uses effective graph configurable before callback metadata for conversation IDs', async () => {
    const defaults: RunnableConfig = {
      configurable: { thread_id: 'default-thread' },
      metadata: { thread_id: 'default-metadata-thread' },
    };
    const cases: RunnableConfig[] = [
      { metadata: { session_id: 'request-metadata' } },
      {
        configurable: { thread_id: 'request-thread' },
        metadata: {
          session_id: 'request-metadata',
          thread_id: 'metadata-thread',
        },
      },
      {
        configurable: { session_id: 'request-session' },
        metadata: { session_id: 'request-metadata' },
      },
      {
        configurable: { conversation_id: 'request-conversation' },
        metadata: { session_id: 'request-metadata' },
      },
      { configurable: {}, metadata: { session_id: 'request-metadata' } },
      {
        configurable: { thread_id: '', session_id: 'request-session' },
        metadata: { session_id: 'request-metadata' },
      },
    ];
    for (const options of cases) {
      let received: RunnableConfig | undefined;
      const operation = new StateGraph(State)
        .addNode('step', (state, config) => {
          received = config;
          return state;
        })
        .addEdge(START, 'step')
        .addEdge('step', END)
        .compile()
        .withConfig(defaults);
      await operation.invoke(input(), options);
      assert.ok(received);
      const expected = [
        received.configurable?.thread_id,
        received.configurable?.session_id,
        received.configurable?.conversation_id,
        received.metadata?.session_id,
        received.metadata?.thread_id,
        received.metadata?.conversation_id,
      ].find(value => typeof value === 'string' && value.length > 0);
      assert.ok(expected);
      assert.equal(
        getTestSpans().at(-1)?.attributes['gen_ai.conversation.id'],
        expected
      );
    }
    const manager = CallbackManager.fromHandlers({});
    manager.addMetadata({ session_id: 'manager-session' });
    await graph().invoke(input(), { callbacks: manager });
    assert.equal(
      getTestSpans().at(-1)?.attributes['gen_ai.conversation.id'],
      'manager-session'
    );
  });

  for (const source of ['call', 'withConfig'] as const) {
    for (const shape of ['array', 'manager'] as const) {
      it(`retains inherited graph context with ${source} ${shape} callbacks without changing SDK notifications`, async () => {
        // Exercise the callback-only parentage path, not active OTel context.
        context.disable();
        const observe = async (enabled: boolean) => {
          if (enabled) instrumentation.enable();
          else instrumentation.disable();
          resetMemoryExporter();
          const events: string[] = [];
          let childThread: unknown;
          const childCallbacks = CallbackManager.fromHandlers({
            handleChainStart(_s, _i, _id, _parent, _tags, _meta, _type, name) {
              events.push(`child:${name}`);
            },
          });
          const handlers = [...childCallbacks.handlers];
          const inheritable = [...childCallbacks.inheritableHandlers];
          const config: RunnableConfig = {
            callbacks: shape === 'array' ? handlers : childCallbacks,
            metadata: { session_id: 'child-metadata' },
          };
          if (source === 'withConfig')
            config.configurable = { thread_id: 'child-default' };
          const childGraph = new StateGraph(State)
            .addNode('step', (state, config) => {
              childThread = config.configurable?.thread_id;
              return state;
            })
            .addEdge(START, 'step')
            .addEdge('step', END)
            .compile({ name: 'child' });
          const child =
            source === 'withConfig'
              ? childGraph.withConfig(config)
              : childGraph;
          const parent = new StateGraph(State)
            .addNode('step', state =>
              child.invoke(state, source === 'call' ? config : undefined)
            )
            .addEdge(START, 'step')
            .addEdge('step', END)
            .compile({ name: 'parent' });
          await parent.invoke(input(), {
            configurable: { thread_id: 'parent-thread' },
            callbacks: [
              {
                handleChainStart(
                  _s,
                  _i,
                  _id,
                  _parent,
                  _tags,
                  _meta,
                  _type,
                  name
                ) {
                  events.push(`parent:${name}`);
                },
              },
            ],
          });
          assert.deepEqual(childCallbacks.handlers, handlers);
          assert.deepEqual(childCallbacks.inheritableHandlers, inheritable);
          return { events, childThread };
        };
        try {
          const baseline = await observe(false);
          assert.deepEqual(await observe(true), baseline);
          assert.ok(baseline.events.some(event => event.endsWith(':child')));
          const spans = getTestSpans();
          assert.equal(spans.length, 2);
          const parent = spans.find(
            span => span.name === 'invoke_workflow parent'
          )!;
          const child = spans.find(
            span => span.name === 'invoke_workflow child'
          )!;
          assert.equal(
            child.parentSpanContext?.spanId,
            parent.spanContext().spanId
          );
          assert.equal(
            child.attributes['gen_ai.conversation.id'],
            baseline.childThread
          );
        } finally {
          context.setGlobalContextManager(
            new AsyncLocalStorageContextManager().enable()
          );
          instrumentation.enable();
        }
      });
    }
  }

  it('traces piped graph streaming through the same normalized callbacks', async () => {
    const operation = graph().pipe(RunnableLambda.from(value => value));
    const chunks: unknown[] = [];
    for await (const chunk of await operation.stream(input()))
      chunks.push(chunk);
    assert.equal(chunks.length, 1);
    const spans = getTestSpans();
    assert.equal(spans.length, 1);
    assert.equal(spans[0].name, 'invoke_workflow test_graph');
    const collection = await reader.collect();
    const recorded = collection.resourceMetrics.scopeMetrics.flatMap(
      scope => scope.metrics
    );
    assert.equal(recorded.length, 1);
    assert.ok(recorded[0].dataPointType === DataPointType.HISTOGRAM);
    assert.equal(recorded[0].dataPoints[0].value.count, 1);
    assert.equal(
      recorded[0].dataPoints[0].value.sum,
      hrTimeToSeconds(spans[0].duration)
    );
  });

  it('uses explicit run names and preserves user callbacks and manager state', async () => {
    const events: string[] = [];
    const callbacks = CallbackManager.fromHandlers({
      handleChainStart(
        _chain,
        _inputs,
        _id,
        _parent,
        _tags,
        _metadata,
        _type,
        name
      ) {
        events.push(`start:${name}`);
      },
      handleChainEnd() {
        events.push('end');
      },
    });
    const handlers = [...callbacks.handlers];
    await graph()
      .withConfig({ callbacks, runName: 'configured' })
      .invoke(input(), { runName: 'request' });
    assert.equal(getTestSpans()[0].name, 'invoke_workflow request');
    assert.ok(events.includes('start:request'));
    assert.ok(events.includes('end'));
    assert.deepEqual(callbacks.handlers, handlers);
  });

  it('parents subgraphs, tool executions and application spans to the graph', async () => {
    const child = graph('child');
    const tool = new DynamicTool({
      name: 'echo',
      description: 'Offline tool',
      func: async value => {
        const span = trace.getTracer('graph-test').startSpan('inside-tool');
        span.end();
        return value;
      },
    });
    const parent = new StateGraph(State)
      .addNode('child', child)
      .addNode('tool', async state => {
        await Promise.resolve();
        const span = trace.getTracer('graph-test').startSpan('inside-node');
        span.end();
        await tool.invoke('hello');
        return state;
      })
      .addEdge(START, 'child')
      .addEdge('child', 'tool')
      .addEdge('tool', END)
      .compile({ name: 'parent' });
    await parent.invoke(input());
    const spans = getTestSpans();
    assert.equal(spans.length, 5);
    const byName = new Map(spans.map(span => [span.name, span]));
    const parentSpan = byName.get('invoke_workflow parent');
    const childSpan = byName.get('invoke_workflow child');
    const toolSpan = byName.get('execute_tool echo');
    assert.ok(parentSpan && childSpan && toolSpan);
    assert.equal(
      childSpan.parentSpanContext?.spanId,
      parentSpan.spanContext().spanId
    );
    assert.equal(
      toolSpan.parentSpanContext?.spanId,
      parentSpan.spanContext().spanId
    );
    assert.equal(
      byName.get('inside-node')?.parentSpanContext?.spanId,
      parentSpan.spanContext().spanId
    );
    assert.equal(
      byName.get('inside-tool')?.parentSpanContext?.spanId,
      toolSpan.spanContext().spanId
    );
  });

  for (const boundary of [
    'sequence',
    'sequence with callbacks',
    'tool',
    'application',
  ] as const) {
    it(`keeps the active ${boundary} as a nested graph's immediate parent`, async () => {
      const child = graph('child');
      const sequence = RunnableSequence.from([
        RunnableLambda.from((state: typeof State.State, config) =>
          child.invoke(
            state,
            boundary === 'sequence with callbacks' ? config : undefined
          )
        ),
        RunnableLambda.from((state: typeof State.State) => state),
      ]).withConfig({ runName: 'middle' });
      const tool = new DynamicTool({
        name: 'middle',
        description: 'Offline graph tool',
        func: async () => {
          await child.invoke(input());
          return 'done';
        },
      });
      const parent = new StateGraph(State)
        .addNode('step', async state => {
          await Promise.resolve();
          if (boundary === 'tool') {
            await tool.invoke('hello');
            return state;
          }
          if (boundary === 'application') {
            return trace
              .getTracer('graph-test')
              .startActiveSpan('application', async span => {
                try {
                  return await child.invoke(state);
                } finally {
                  span.end();
                }
              });
          }
          return sequence.invoke(state);
        })
        .addEdge(START, 'step')
        .addEdge('step', END)
        .compile({ name: 'parent' });
      await parent.invoke(input());
      const spans = getTestSpans();
      assert.equal(spans.length, 3);
      const parentSpan = spans.find(
        span => span.name === 'invoke_workflow parent'
      );
      const childSpan = spans.find(
        span => span.name === 'invoke_workflow child'
      );
      const middleSpan = spans.find(
        span => span !== parentSpan && span !== childSpan
      );
      assert.ok(parentSpan && childSpan && middleSpan);
      assert.equal(
        middleSpan.parentSpanContext?.spanId,
        parentSpan.spanContext().spanId
      );
      assert.equal(
        childSpan.parentSpanContext?.spanId,
        middleSpan.spanContext().spanId
      );
    });
  }

  for (const kind of ['callable', 'sequence', 'internal-sequence'] as const) {
    it(`preserves intermediate parents inside graph nodes (${kind})`, async () => {
      const tracer = trace.getTracer('graph-test');
      const tool = new DynamicTool({
        name: 'echo',
        description: 'Offline tool',
        func: async value => {
          await Promise.resolve();
          tracer.startSpan('inside-tool').end();
          return value;
        },
      });
      const toolNode = new ToolNode([tool], { handleToolErrors: false });
      const sequence = RunnableSequence.from([
        RunnableLambda.from(value => value),
        toolNode,
      ]);
      sequence.omitSequenceTags = kind === 'internal-sequence';
      const operation = new StateGraph(State)
        .addNode('step', async (state, config) =>
          tracer.startActiveSpan('intermediate', async span => {
            try {
              await Promise.resolve();
              const request = {
                messages: [
                  new AIMessage({
                    content: '',
                    tool_calls: [
                      { name: 'echo', args: { input: 'hello' }, id: 'call-1' },
                    ],
                  }),
                ],
              };
              await (kind === 'callable' ? toolNode : sequence).invoke(
                request,
                kind === 'callable' ? config : { ...config, runName: 'nested' }
              );
              assert.equal(trace.getSpan(context.active()), span);
              return state;
            } finally {
              span.end();
            }
          })
        )
        .addEdge(START, 'step')
        .addEdge('step', END)
        .compile({ name: 'parent' });
      await tracer.startActiveSpan('request', async span => {
        try {
          await operation.invoke(input());
          assert.equal(trace.getSpan(context.active()), span);
        } finally {
          span.end();
        }
      });
      const spans = getTestSpans();
      const expected = [
        'request',
        'invoke_workflow parent',
        'intermediate',
        ...(kind === 'sequence' ? ['invoke_workflow nested'] : []),
        'execute_tool echo',
        'inside-tool',
      ];
      assert.deepEqual(
        spans.map(span => span.name).sort(),
        [...expected].sort()
      );
      for (let i = 1; i < expected.length; i++) {
        const parent = spans.find(span => span.name === expected[i - 1]);
        const child = spans.find(span => span.name === expected[i]);
        assert.ok(parent && child);
        assert.equal(
          child.parentSpanContext?.spanId,
          parent.spanContext().spanId,
          `${child.name} should remain a child of ${parent.name}`
        );
      }
      assert.equal(trace.getSpan(context.active()), undefined);
    });
  }

  for (const method of ['invoke', 'stream'] as const) {
    for (const signal of ['interrupt', 'parent command'] as const) {
      it(`completes nested graph ${signal} callbacks without failures for ${method}`, async () => {
        instrumentation.setConfig({ captureContent: 'span_only' });
        const onError = sinon.spy();
        const child = new StateGraph(State)
          .addNode('signal', () => {
            if (signal === 'parent command')
              return new Command({
                graph: Command.PARENT,
                goto: 'done',
                update: { messages: [new AIMessage('redirected')] },
              });
            return {
              messages: [new AIMessage(interrupt<string>('approval needed'))],
            };
          })
          .addEdge(START, 'signal')
          .addEdge('signal', END)
          .compile({ name: 'child' });
        const operation = new StateGraph(State)
          .addNode('child', child, { ends: ['done'] })
          .addNode('done', state => state)
          .addEdge(START, 'child')
          .addEdge('child', 'done')
          .addEdge('done', END)
          .compile({ name: 'parent', checkpointer: new MemorySaver() });
        const config = {
          configurable: { thread_id: 'control-flow' },
          callbacks: [{ handleChainError: onError }],
        };
        const run = async (value: Parameters<typeof operation.invoke>[0]) => {
          if (method === 'invoke') return operation.invoke(value, config);
          let output;
          for await (const chunk of await operation.stream(value, {
            ...config,
            streamMode: 'values',
          }))
            output = chunk;
          return output;
        };
        let output = await run(input());
        assert.ok(
          onError.getCalls().some(call => {
            const error = call.args[0];
            return (
              error.name ===
                (signal === 'interrupt' ? 'GraphInterrupt' : 'ParentCommand') &&
              error.is_bubble_up === true
            );
          }),
          'the SDK must deliver the control-flow signal to user callbacks'
        );
        assert.equal(getTestSpans().length, 2);
        const childSpan = getTestSpans().find(
          span => span.name === 'invoke_workflow child'
        );
        assert.ok(childSpan);
        assert.equal(childSpan.attributes['gen_ai.output.messages'], undefined);
        if (signal === 'interrupt')
          output = await run(new Command({ resume: 'approved' }));
        assert.deepEqual(output, {
          messages: [
            new AIMessage(signal === 'interrupt' ? 'approved' : 'redirected'),
          ],
          privateState: 'not message content',
        });
        const count = signal === 'interrupt' ? 2 : 1;
        const spans = getTestSpans();
        assert.equal(spans.length, 2 * count);
        for (const span of spans) {
          assert.deepEqual(span.status, { code: SpanStatusCode.UNSET });
          assert.equal(span.attributes['error.type'], undefined);
          assert.deepEqual(span.events, []);
        }
        const result = await reader.collect();
        const recorded = result.resourceMetrics.scopeMetrics.flatMap(
          scope => scope.metrics
        );
        assert.equal(recorded.length, 1);
        assert.equal(
          recorded[0].descriptor.name,
          'gen_ai.invoke_agent.duration'
        );
        const histogram = recorded[0];
        assert.ok(histogram.dataPointType === DataPointType.HISTOGRAM);
        assert.deepEqual(
          histogram.dataPoints
            .map(point => point.attributes['gen_ai.agent.name'])
            .sort(),
          ['child', 'parent']
        );
        for (const point of histogram.dataPoints) {
          assert.equal(point.value.count, count);
          assert.deepEqual(point.attributes, {
            'gen_ai.operation.name': 'invoke_workflow',
            'gen_ai.agent.name': point.attributes['gen_ai.agent.name'],
          });
        }
      });
    }

    it(`records callback failures and preserves the SDK error for ${method}`, async () => {
      const failure = new TypeError('private graph failure');
      const operation = new StateGraph(State)
        .addNode('fail', () => {
          throw failure;
        })
        .addEdge(START, 'fail')
        .addEdge('fail', END)
        .compile({ name: 'failure' });
      await assert.rejects(
        async () => {
          if (method === 'invoke') await operation.invoke(input());
          else
            for await (const chunk of await operation.stream(input())) {
              assert.ok(chunk);
            }
        },
        error => error === failure
      );
      const spans = getTestSpans();
      assert.equal(spans.length, 1);
      assert.deepEqual(spans[0].status, { code: SpanStatusCode.ERROR });
      assert.equal(spans[0].attributes['error.type'], 'TypeError');
      assert.deepEqual(spans[0].events, []);
      assert.ok(!JSON.stringify(spans[0].attributes).includes(failure.message));
      const result = await reader.collect();
      const recorded = result.resourceMetrics.scopeMetrics.flatMap(
        scope => scope.metrics
      );
      assert.equal(recorded.length, 1);
      assert.ok(recorded[0].dataPointType === DataPointType.HISTOGRAM);
      assert.equal(recorded[0].dataPoints.length, 1);
      assert.equal(recorded[0].dataPoints[0].value.count, 1);
      assert.deepEqual(recorded[0].dataPoints[0].attributes, {
        'gen_ai.operation.name': 'invoke_workflow',
        'gen_ai.agent.name': 'failure',
        'error.type': 'TypeError',
      });
    });
  }

  for (const kind of ['getter', 'proxy'] as const) {
    it(`completes graph failures when the bubble-up ${kind} throws`, async () => {
      const end = sinon.spy();
      const warn = sinon.spy();
      const callbacks = addGraphCallbacks(
        new CallbackManager(),
        CallbackManager,
        () => context.active(),
        end,
        { ...diag, warn }
      );
      const run = await callbacks.handleChainStart(
        { lc: 1, type: 'not_implemented', id: ['graph'] },
        {}
      );
      const inherited = run.getChild();
      const inspectedContexts: unknown[] = [];
      const readMarker = sinon.spy(() => {
        inspectedContexts.push(getGraphContext(inherited));
        throw new Error('private marker failure');
      });
      const error = new Error('private graph failure');
      const failure =
        kind === 'getter'
          ? Object.defineProperty(error, 'is_bubble_up', { get: readMarker })
          : new Proxy(error, {
              get(target, key, receiver) {
                return key === 'is_bubble_up'
                  ? readMarker()
                  : Reflect.get(target, key, receiver);
              },
            });
      assert.equal(getGraphContext(inherited), context.active());
      await run.handleChainError(failure);
      await run.handleChainError(failure);
      await run.handleChainEnd({});
      assert.equal(end.callCount, 1);
      assert.equal(end.firstCall.args[0], undefined);
      assert.equal(end.firstCall.args[1].error, failure);
      assert.equal(getGraphContext(inherited), undefined);
      assert.equal(readMarker.callCount, 1);
      assert.deepEqual(inspectedContexts, [undefined]);
      assert.equal(warn.callCount, 1);
      assert.deepEqual(warn.firstCall.args, [
        'LangChain: could not classify graph failure',
      ]);
    });
  }

  it('does not emit graph telemetry when disabled or suppressed', async () => {
    instrumentation.disable();
    await graph().invoke(input());
    assert.deepEqual(getTestSpans(), []);
    instrumentation.enable();
    await context.with(suppressTracing(context.active()), () =>
      graph().invoke(input())
    );
    assert.deepEqual(getTestSpans(), []);
  });

  it('leaves standalone runnable and existing composed workflow boundaries unchanged', async () => {
    await RunnableLambda.from(value => value).invoke('hello');
    assert.deepEqual(getTestSpans(), []);
    await RunnableSequence.from([
      RunnableLambda.from(value => value),
      RunnableLambda.from(value => value),
    ]).invoke('hello');
    assert.equal(getTestSpans().length, 1);
  });

  it('keeps overlapping invocations with the same SDK run ID independent', async () => {
    const operation = graph();
    await Promise.all([
      operation.invoke(input(), {
        runId: '11111111-1111-4111-8111-111111111111',
        runName: 'first',
      }),
      operation.invoke(input(), {
        runId: '11111111-1111-4111-8111-111111111111',
        runName: 'second',
      }),
    ]);
    assert.deepEqual(
      getTestSpans()
        .map(span => span.name)
        .sort(),
      ['invoke_workflow first', 'invoke_workflow second']
    );
  });

  it('observes event streaming without duplicate workflow spans', async () => {
    const events: unknown[] = [];
    for await (const event of graph().streamEvents(input(), { version: 'v2' }))
      events.push(event);
    assert.ok(events.length > 0);
    assert.equal(getTestSpans().length, 1);
    assert.equal(getTestSpans()[0].name, 'invoke_workflow test_graph');
  });

  for (const version of ['v1', 'v2'] as const) {
    for (const shape of ['array', 'manager'] as const) {
      for (const fails of [false, true]) {
        it(`preserves configured ${shape} callbacks and completes every span for streamEvents ${version} (fails=${fails})`, async () => {
          const events: string[] = [];
          const callbacks = CallbackManager.fromHandlers({
            handleChainStart(
              _chain,
              _input,
              _id,
              _parent,
              _tags,
              _metadata,
              _type,
              name
            ) {
              events.push(`start:${name}`);
            },
            handleChainEnd() {
              events.push('end');
            },
            handleChainError() {
              events.push('error');
            },
          });
          const handlers = [...callbacks.handlers];
          const inheritableHandlers = [...callbacks.inheritableHandlers];
          const failure = new TypeError('synthetic graph failure');
          const operation = new StateGraph(State)
            .addNode('step', state => {
              if (fails) throw failure;
              return state;
            })
            .addEdge(START, 'step')
            .addEdge('step', END)
            .compile({ name: 'configured' })
            .withConfig({
              callbacks: shape === 'array' ? callbacks.handlers : callbacks,
            });
          const onStart = sinon.spy();
          const onEnd = sinon.spy();
          const provider = new TracerProvider({
            spanProcessors: [
              {
                onStart,
                onEnd,
                forceFlush: async () => {},
                shutdown: async () => {},
              },
            ],
          });
          instrumentation.setTracerProvider(provider);
          const consume = async () => {
            for await (const event of operation.streamEvents(input(), {
              version,
            })) {
              assert.ok(event);
            }
          };
          const run = async () => {
            if (fails)
              await assert.rejects(consume, error => error === failure);
            else await consume();
          };
          try {
            instrumentation.disable();
            await run();
            const baseline = [...events];
            events.length = 0;
            instrumentation.enable();
            await run();
            assert.deepEqual(events, baseline);
            assert.deepEqual(callbacks.handlers, handlers);
            assert.deepEqual(
              callbacks.inheritableHandlers,
              inheritableHandlers
            );
            assert.equal(onStart.callCount, 1);
            assert.equal(onEnd.callCount, 1);
            assert.equal(onStart.firstCall.args[0], onEnd.firstCall.args[0]);
          } finally {
            await provider.shutdown();
          }
        });
      }
    }
  }

  it('preserves the stream Promise and the SDK stream object', async () => {
    instrumentation.disable();
    const original = sinon.spy(Pregel.prototype, 'stream');
    instrumentation.enable();
    const result = graph().stream(input());
    assert.equal(result, original.returnValues[0]);
    const stream = await result;
    assert.equal(stream, await original.returnValues[0]);
    for await (const chunk of stream) {
      assert.ok(chunk);
    }
    assert.equal(getTestSpans().length, 1);
  });

  it('records one graph invocation per batch input', async () => {
    const results = await graph().batch([input(), input()]);
    assert.equal(results.length, 2);
    assert.equal(getTestSpans().length, 2);
  });

  it('finishes an active run after configuration changes and disablement', async () => {
    const operation = new StateGraph(State)
      .addNode('step', () => {
        instrumentation.setConfig({ captureContent: 'no_content' });
        instrumentation.disable();
        return { messages: [new AIMessage('finished')] };
      })
      .addEdge(START, 'step')
      .addEdge('step', END)
      .compile({ name: 'inflight' });
    instrumentation.setConfig({ captureContent: 'span_only' });
    await operation.invoke(input());
    const spans = getTestSpans();
    assert.equal(spans.length, 1);
    assert.equal(spans[0].name, 'invoke_workflow inflight');
    assert.ok(spans[0].attributes['gen_ai.input.messages']);
    assert.ok(spans[0].attributes['gen_ai.output.messages']);
  });

  it('keeps one graph marker and retains user callbacks for recursive calls to the same graph', async () => {
    const names: string[] = [];
    const step = async (
      state: typeof State.State,
      config: RunnableConfig
    ): Promise<typeof State.State> => {
      assert.ok(config.callbacks instanceof CallbackManager);
      assert.equal(
        config.callbacks.handlers.filter(
          handler => handler.name === 'opentelemetry_langchain_graph_parent'
        ).length,
        1
      );
      if (state.privateState === 'nested') {
        trace.getTracer('graph-test').startSpan('inside-recursive-graph').end();
        return state;
      }
      return operation.invoke(
        { ...state, privateState: 'nested' },
        { runName: 'inner' }
      );
    };
    const operation = new StateGraph(State)
      .addNode('step', step)
      .addEdge(START, 'step')
      .addEdge('step', END)
      .compile({ name: 'outer' });
    await operation.invoke(input(), {
      callbacks: [
        {
          handleChainStart(
            _chain,
            _input,
            _id,
            _parent,
            _tags,
            _metadata,
            _type,
            name
          ) {
            if (name) names.push(name);
          },
        },
      ],
    });
    assert.ok(names.includes('inner'));
    const spans = getTestSpans();
    assert.equal(spans.length, 3);
    const outer = spans.find(span => span.name === 'invoke_workflow outer');
    const inner = spans.find(span => span.name === 'invoke_workflow inner');
    assert.ok(outer && inner);
    assert.equal(inner.parentSpanContext?.spanId, outer.spanContext().spanId);
    assert.equal(
      spans.find(span => span.name === 'inside-recursive-graph')
        ?.parentSpanContext?.spanId,
      inner.spanContext().spanId
    );
  });

  for (const outcome of ['completed', 'skipped'] as const) {
    it(`does not fall back to an ancestor marker for a ${outcome} child graph`, async () => {
      const parentContext = context.active();
      const parentCallbacks = addGraphCallbacks(
        new CallbackManager(),
        CallbackManager,
        () => parentContext,
        () => {},
        diag
      );
      const serialized = graph().toJSON();
      const parentRun = await parentCallbacks.handleChainStart(serialized, {});
      const inherited = parentRun.getChild();
      const originalHandlers = [...inherited.handlers];
      const start = sinon
        .stub()
        .returns(
          outcome === 'skipped'
            ? undefined
            : parentContext.setValue(Symbol('child'), true)
        );
      const childCallbacks = addGraphCallbacks(
        inherited.copy(),
        CallbackManager,
        start,
        () => {},
        diag
      );
      const childRun = await childCallbacks.handleChainStart(serialized, {});
      try {
        assert.equal(start.firstCall.args[2], parentContext);
        if (outcome === 'completed') await childRun.handleChainEnd({});
        const descendants = childRun.getChild();
        assert.equal(getGraphContext(descendants), undefined);
        assert.equal(getGraphContext(descendants.handlers), undefined);
        assert.deepEqual(inherited.handlers, originalHandlers);
        assert.deepEqual(inherited.inheritableHandlers, originalHandlers);
        assert.equal(getGraphContext(inherited), parentContext);
      } finally {
        await childRun.handleChainEnd({});
        await parentRun.handleChainEnd({});
      }
    });
  }

  it('does not synthesize a completion when stream consumption stops early', async () => {
    let graphRun: string | undefined;
    let completions = 0;
    const callbacks = {
      handleChainStart(
        _chain: unknown,
        _input: unknown,
        id: string,
        _parent: unknown,
        _tags: unknown,
        _metadata: unknown,
        _type: unknown,
        name?: string
      ) {
        if (name === 'early') graphRun = id;
      },
      handleChainEnd(_output: unknown, id: string) {
        if (id === graphRun) completions++;
      },
      handleChainError(_error: unknown, id: string) {
        if (id === graphRun) completions++;
      },
    };
    const stream = await graph('early').stream(input(), {
      callbacks: [callbacks],
    });
    for await (const chunk of stream) {
      assert.ok(chunk);
      break;
    }
    assert.equal(getTestSpans().length, completions);
  });

  it('leaves accessor-backed callback configuration to the SDK', async () => {
    let reads = 0;
    let starts = 0;
    const callbacks = [
      {
        handleChainStart() {
          starts++;
        },
      },
    ];
    const options = {
      get callbacks() {
        reads++;
        return callbacks;
      },
    };
    const operation = graph();
    const consume = async () => {
      for await (const chunk of await operation.stream(input(), options))
        assert.ok(chunk);
    };
    instrumentation.disable();
    await consume();
    const baseline = { reads, starts };
    reads = starts = 0;
    instrumentation.enable();
    await consume();
    assert.deepEqual({ reads, starts }, baseline);
    assert.equal(getTestSpans().length, 1);
  });

  it('does not make a validation failure into a successful operation', async () => {
    await assert.rejects(
      graph().invoke(input(), { recursionLimit: 0 }),
      /recursionLimit/
    );
    assert.deepEqual(getTestSpans(), []);
  });

  it('does not create agent-name dimensions from the SDK class name', async () => {
    const unnamed = new StateGraph(State)
      .addNode('step', state => state)
      .addEdge(START, 'step')
      .addEdge('step', END)
      .compile();
    await unnamed.invoke(input());
    assert.equal(getTestSpans()[0].name, 'invoke_workflow');
    assert.equal(getTestSpans()[0].attributes['gen_ai.agent.name'], undefined);
    const collection = await reader.collect();
    const recorded = collection.resourceMetrics.scopeMetrics.flatMap(
      scope => scope.metrics
    );
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].descriptor.name, 'gen_ai.invoke_agent.duration');
    assert.deepEqual(recorded[0].dataPoints[0].attributes, {
      'gen_ai.operation.name': 'invoke_workflow',
    });
  });

  it('only observes createAgent invoke, not direct graph or streaming calls', async () => {
    class Model extends FakeChatModel {
      override bindTools() {
        return this;
      }
    }
    const agent = createAgent({ model: new Model({}), tools: [] });
    const state = { messages: [new HumanMessage('hello')] };
    await agent.graph.invoke(state);
    for await (const chunk of await agent.stream(state)) assert.ok(chunk);
    assert.deepEqual(getTestSpans(), []);
    await agent.invoke(state);
    assert.deepEqual(
      getTestSpans().map(span => span.name),
      ['invoke_agent']
    );
    if ('withConfig' in agent && typeof agent.withConfig === 'function') {
      await agent.withConfig({ runName: 'renamed-agent' }).invoke({
        messages: [new HumanMessage('hello')],
      });
      assert.deepEqual(
        getTestSpans().map(span => span.name),
        ['invoke_agent', 'invoke_agent']
      );
    }
  });

  it('records the createAgent description only when provided', async () => {
    const model = new (class extends FakeChatModel {
      override bindTools() {
        return this;
      }
    })({});
    for (const description of ['Looks up weather forecasts', undefined]) {
      const agent = createAgent({
        model,
        tools: [],
        description,
        systemPrompt: 'Use the weather tool.',
      });
      await agent.invoke({ messages: [new HumanMessage('hello')] });
    }
    const spans = getTestSpans();
    assert.deepEqual(
      spans.map(span => span.name),
      ['invoke_agent', 'invoke_agent']
    );
    assert.equal(
      spans[0].attributes['gen_ai.agent.description'],
      'Looks up weather forecasts'
    );
    assert.ok(!('gen_ai.agent.description' in spans[1].attributes));
  });

  it('does not interpret createAgent middleware state or retained assistant history as new messages', async () => {
    instrumentation.setConfig({ captureContent: 'span_only' });
    const model = new (class extends FakeChatModel {
      override bindTools() {
        return this;
      }
    })({});
    const generate = sinon.spy(model, '_generate');
    const agent = createAgent({
      model,
      tools: [],
      middleware: [
        createMiddleware({
          name: 'skipModel',
          wrapModelCall: request => {
            const last = request.messages.at(-1);
            return last instanceof AIMessage ? last : new AIMessage('cached');
          },
        }),
      ],
    });
    const privateState = { input: 'private input', output: 'private output' };
    await Reflect.apply(agent.invoke, agent, [privateState]);
    const retained = new AIMessage('earlier answer');
    await agent.invoke({ messages: [new HumanMessage('hello'), retained] });
    assert.equal(generate.callCount, 0);
    const spans = getTestSpans();
    assert.equal(spans.length, 2);
    assert.equal(spans[0].attributes['gen_ai.input.messages'], undefined);
    assert.ok(!JSON.stringify(spans[0].attributes).includes('private'));
    assert.equal(spans[0].attributes['gen_ai.output.messages'], undefined);
    assert.equal(spans[1].attributes['gen_ai.output.messages'], undefined);
  });

  it('keeps createAgent ownership when initialization invokes its graph directly', async () => {
    instrumentation.setConfig({ captureContent: 'span_only' });
    const checkpointer = new MemorySaver();
    const agent = createAgent({
      name: 'outer',
      model: new (class extends FakeChatModel {
        override bindTools() {
          return this;
        }
      })({}),
      tools: [],
      checkpointer,
      middleware: [createMiddleware({ name: 'noop', beforeModel: () => ({}) })],
    });
    const original = checkpointer.getTuple.bind(checkpointer);
    let reentered = false;
    sinon.stub(checkpointer, 'getTuple').callsFake(async config => {
      if (!reentered) {
        reentered = true;
        await agent.graph.invoke(
          { messages: [new HumanMessage('inner graph')] },
          {
            ...config,
            configurable: { ...config.configurable, thread_id: 'inner' },
          }
        );
      }
      return original(config);
    });
    const result = await agent.invoke(
      { messages: [new HumanMessage('outer agent')] },
      {
        configurable: { thread_id: 'outer' },
      }
    );
    assert.equal(result.messages.at(-1)?.content, 'outer agent');
    assert.ok(reentered);
    const spans = getTestSpans();
    assert.equal(spans.length, 1);
    assert.equal(spans[0].attributes['gen_ai.conversation.id'], 'outer');
    assert.ok(!JSON.stringify(spans[0].attributes).includes('inner graph'));
  });

  for (const capture of ['no_content', 'span_only'] as const) {
    it(`parents the donated createAgent tool loop without tracing model or graph internals (${capture})`, async () => {
      instrumentation.setConfig({ captureContent: capture });
      const model = new (class extends FakeChatModel {
        override bindTools() {
          return this;
        }
        override async _generate(
          ...[history]: Parameters<FakeChatModel['_generate']>
        ) {
          const message =
            history.at(-1)?._getType() === 'tool'
              ? new AIMessage('sunny')
              : new AIMessage({
                  content: '',
                  tool_calls: [
                    {
                      name: 'get_weather',
                      args: { input: 'Tokyo' },
                      id: 'weather-1',
                    },
                  ],
                });
          return { generations: [{ text: '', message }] };
        }
      })({});
      const tool = new DynamicTool({
        name: 'get_weather',
        description: 'Offline weather',
        func: async city => `weather for ${city}`,
      });
      const agent = createAgent({ name: 'weather', model, tools: [tool] });
      const onToolEnd = sinon.spy();
      const result = await agent.invoke(
        { messages: [new HumanMessage('forecast?')] },
        {
          callbacks: [{ handleToolEnd: onToolEnd }],
          metadata: { session_id: 'thread-1' },
        }
      );
      assert.equal(result.messages.at(-1)?.content, 'sunny');
      assert.equal(onToolEnd.callCount, 1);
      const spans = getTestSpans();
      assert.deepEqual(spans.map(span => span.name).sort(), [
        'execute_tool get_weather',
        'invoke_agent weather',
      ]);
      const [toolSpan, agentSpan] = spans;
      assert.equal(
        toolSpan.parentSpanContext?.spanId,
        agentSpan.spanContext().spanId
      );
      assert.equal(agentSpan.kind, SpanKind.INTERNAL);
      assert.equal(
        agentSpan.attributes['gen_ai.operation.name'],
        'invoke_agent'
      );
      assert.equal(agentSpan.attributes['gen_ai.conversation.id'], 'thread-1');
      for (const [key, role, text] of [
        ['gen_ai.input.messages', 'user', 'forecast?'],
        ['gen_ai.output.messages', 'assistant', 'sunny'],
      ]) {
        assert.equal(
          agentSpan.attributes[key],
          capture === 'no_content'
            ? undefined
            : JSON.stringify([
                { role, parts: [{ type: 'text', content: text }] },
              ])
        );
      }
    });
  }

  it('keeps concurrent createAgent callbacks under their own caller', async () => {
    const agent = createAgent({
      model: new (class extends FakeChatModel {
        override bindTools() {
          return this;
        }
      })({}),
      tools: [],
    });
    const tracer = trace.getTracer('agent-caller');
    await Promise.all(
      ['first', 'second'].map(id =>
        tracer.startActiveSpan(id, async parent => {
          try {
            await agent.invoke(input(), { metadata: { session_id: id } });
          } finally {
            parent.end();
          }
        })
      )
    );
    const spans = getTestSpans();
    assert.equal(spans.length, 4);
    for (const id of ['first', 'second']) {
      const parent = spans.find(s => s.name === id);
      const child = spans.find(
        s => s.attributes['gen_ai.conversation.id'] === id
      );
      assert.ok(parent && child);
      assert.equal(
        child.parentSpanContext?.spanId,
        parent.spanContext().spanId
      );
    }
  });

  for (const [capture, callbacks] of [
    ['no_content', 'child'],
    ['span_only', 'child'],
    ['no_content', 'implicit'],
    ['no_content', 'parentConfig'],
    ['no_content', 'copied handlers'],
    ['no_content', 'disabled'],
    ['no_content', 'nested chain'],
  ] as const) {
    it(`sums a createAgent run's own model usage and reports its last finish reason (${capture}, ${callbacks})`, async () => {
      instrumentation.setConfig({ captureContent: capture });
      const inTool = new (class extends FakeChatModel {
        override async _generate() {
          const message = reply('rainy', [1000, 500], 'length');
          return { generations: [{ text: '', message }] };
        }
      })({});
      const model = new (class extends FakeChatModel {
        override bindTools() {
          return this;
        }
        override async _generate(
          ...[history]: Parameters<FakeChatModel['_generate']>
        ) {
          const answered = history.at(-1)?._getType() === 'tool';
          const message = answered
            ? reply('sunny', [20, 7], 'stop')
            : reply('', [10, 5], 'tool_calls');
          if (!answered)
            message.tool_calls = [
              {
                name: 'get_weather',
                args: { input: 'Tokyo' },
                id: 'weather-1',
              },
            ];
          // Every candidate carries the usage of the whole call.
          const candidate = reply('unused', [20, 7], 'length');
          return {
            generations: [
              { text: '', message },
              ...(answered ? [{ text: '', message: candidate }] : []),
            ],
          };
        }
      })({});
      const agent = createAgent({
        name: 'weather',
        model,
        middleware:
          callbacks === 'disabled'
            ? [
                createMiddleware({
                  name: 'disable',
                  wrapToolCall: async (request, handler) => {
                    instrumentation.disable();
                    return handler(request);
                  },
                }),
              ]
            : [],
        tools: [
          new DynamicTool({
            name: 'get_weather',
            description: 'Offline weather',
            func: async (city, runManager, parentConfig) => {
              if (callbacks === 'implicit')
                return String((await inTool.invoke(city)).content);
              if (callbacks === 'copied handlers') {
                assert.ok(runManager);
                const handlers = [...runManager.getChild().handlers];
                return String(
                  (await inTool.invoke(city, { callbacks: handlers })).content
                );
              }
              const config =
                callbacks === 'parentConfig'
                  ? parentConfig
                  : { callbacks: runManager?.getChild() };
              if (callbacks === 'nested chain') {
                const chain = RunnableLambda.from((value: string) =>
                  inTool.invoke(value)
                );
                return String((await chain.invoke(city, config)).content);
              }
              return String((await inTool.invoke(city, config)).content);
            },
          }),
        ],
      });
      const result = await agent.invoke({
        messages: [new HumanMessage('forecast?')],
      });
      assert.equal(result.messages.at(-2)?.content, 'rainy');
      assert.equal(result.messages.at(-1)?.content, 'sunny');
      const span = getTestSpans().find(s => s.name === 'invoke_agent weather');
      assert.ok(span);
      assert.equal(span.attributes['gen_ai.usage.input_tokens'], 30);
      assert.equal(span.attributes['gen_ai.usage.output_tokens'], 12);
      assert.deepEqual(span.attributes['gen_ai.response.finish_reasons'], [
        'stop',
      ]);
    });
  }

  it('keeps the usage of completed model calls when a createAgent run fails', async () => {
    const failure = new TypeError('second call failed');
    const model = new (class extends FakeChatModel {
      override bindTools() {
        return this;
      }
      override async _generate(
        ...[history]: Parameters<FakeChatModel['_generate']>
      ) {
        if (history.at(-1)?._getType() === 'tool') throw failure;
        const message = new AIMessage({
          content: '',
          tool_calls: [{ name: 'echo', args: { input: 'x' }, id: 'echo-1' }],
          usage_metadata: {
            input_tokens: 10,
            output_tokens: 5,
            total_tokens: 15,
          },
          response_metadata: { finish_reason: 'tool_calls' },
        });
        return { generations: [{ text: '', message }] };
      }
    })({});
    const agent = createAgent({
      name: 'failed',
      model,
      tools: [
        new DynamicTool({
          name: 'echo',
          description: 'Echo',
          func: async value => value,
        }),
      ],
    });
    await assert.rejects(
      agent.invoke({ messages: [new HumanMessage('hello')] }),
      error => error === failure
    );
    const span = getTestSpans().find(s => s.name === 'invoke_agent failed');
    assert.ok(span);
    assert.equal(span.attributes['error.type'], 'TypeError');
    assert.equal(span.attributes['gen_ai.usage.input_tokens'], 10);
    assert.equal(span.attributes['gen_ai.usage.output_tokens'], 5);
    assert.ok(!('gen_ai.response.finish_reasons' in span.attributes));
  });

  describe('createAgent middleware', () => {
    type Hooks = Omit<Parameters<typeof createMiddleware>[0], 'name'>;
    type AgentOptions = Partial<Parameters<typeof createAgent>[0]>;

    const question = () => ({ messages: [new HumanMessage('forecast?')] });
    const hookModel = chatModel(() => reply('hook', [1000, 500], 'length'));
    const callModel = async () => {
      await hookModel.invoke('question');
    };

    /** The agent's own two model calls add up to 30 input and 12 output tokens. */
    async function run(hooks: Hooks, options: AgentOptions = {}) {
      const agent = createAgent({
        model: chatModel(history =>
          history.at(-1)?._getType() === 'tool'
            ? reply('sunny', [20, 7], 'stop')
            : reply('', [10, 5], 'tool_calls', {
                name: 'get_weather',
                args: { input: 'Tokyo' },
              })
        ),
        tools: [
          new DynamicTool({
            name: 'get_weather',
            description: 'Offline weather',
            func: async city => `weather for ${city}`,
          }),
        ],
        ...options,
        name: 'outer',
        middleware: [createMiddleware({ name: 'hooks', ...hooks })],
      });
      await agent.invoke(question());
      const span = getTestSpans().find(s => s.name === 'invoke_agent outer');
      assert.ok(span);
      return {
        input: span.attributes['gen_ai.usage.input_tokens'],
        output: span.attributes['gen_ai.usage.output_tokens'],
        finishReasons: span.attributes['gen_ai.response.finish_reasons'],
      };
    }

    /** Runs the action nine times, from every hook that LangChain has. */
    const everyHook = (action: () => Promise<void>) =>
      ({
        beforeAgent: action,
        beforeModel: action,
        afterModel: action,
        afterAgent: action,
        wrapModelCall: async (request, handler) => {
          const response = await handler(request);
          await action();
          return response;
        },
        wrapToolCall: async (request, handler) => {
          await action();
          return handler(request);
        },
      }) satisfies Hooks;

    const consume = async (stream: AsyncIterable<unknown>) => {
      for await (const chunk of stream) assert.ok(chunk);
    };
    const nestedAgent = () => createAgent({ model: hookModel, tools: [] });
    const prebuiltAgent = () => createReactAgent({ llm: hookModel, tools: [] });
    const nestedGraph = () =>
      new StateGraph(State)
        .addNode('respond', async () => {
          await callModel();
          return { messages: [new AIMessage('graph result')] };
        })
        .addEdge(START, 'respond')
        .addEdge('respond', END)
        .compile();
    const nestedRuns: Record<string, () => Promise<unknown>> = {
      'createAgent invoke': () => nestedAgent().invoke(question()),
      'createAgent stream': async () =>
        consume(await nestedAgent().stream(question())),
      'createAgent streamEvents': () =>
        consume(nestedAgent().streamEvents(question(), { version: 'v2' })),
      'createReactAgent invoke': () => prebuiltAgent().invoke(question()),
      'createReactAgent stream': async () =>
        consume(await prebuiltAgent().stream(question())),
      'createReactAgent with forwarded handlers': () => {
        const { callbacks } = getConfig();
        assert.ok(callbacks instanceof CallbackManager);
        return prebuiltAgent().invoke(question(), {
          callbacks: [...callbacks.handlers],
        });
      },
      'graph invoke': () => nestedGraph().invoke(input()),
      'graph stream': async () => consume(await nestedGraph().stream(input())),
      'suppressed graph': () =>
        context.with(suppressTracing(context.active()), () =>
          nestedGraph().invoke(input())
        ),
      'graph after disablement': () => {
        instrumentation.disable();
        return nestedGraph().invoke(input());
      },
    };
    for (const [name, nestedRun] of Object.entries(nestedRuns)) {
      it(`does not count the model calls of a nested run (${name})`, async () => {
        const hooks = everyHook(async () => {
          await nestedRun();
        });
        assert.deepEqual(await run(hooks), {
          input: 30,
          output: 12,
          finishReasons: ['stop'],
        });
      });
    }

    it("counts a hook's own model calls, also after a nested run", async () => {
      const hooks = everyHook(async () => {
        await prebuiltAgent().invoke(question());
        await callModel();
      });
      assert.deepEqual(await run(hooks), {
        input: 30 + 9 * 1000,
        output: 12 + 9 * 500,
        finishReasons: ['stop'],
      });
    });

    const removeAnswer = (messages: BaseMessage[]) =>
      new RemoveMessage({ id: messages.at(-1)?.id ?? '' });
    const rewriteAnswer = (keepId: boolean): Hooks => ({
      wrapModelCall: async (request, handler) => {
        const response = await handler(request);
        return AIMessage.isInstance(response) && response.content
          ? new AIMessage({
              id: keepId ? response.id : undefined,
              content: 'rewritten',
            })
          : response;
      },
    });

    /** Calls the tool, then answers with structured output from the provider. */
    const nativeAnswer = (): AgentOptions => {
      const model = chatModel(history =>
        history.at(-1)?._getType() === 'tool'
          ? reply('{"sky":"sunny"}', [20, 7], 'stop')
          : reply('', [10, 5], 'tool_calls', {
              name: 'get_weather',
              args: { input: 'Tokyo' },
            })
      );
      // Newer releases read the profile, older ones know this name.
      Object.defineProperty(model, 'profile', {
        value: { structuredOutput: true },
      });
      model.getName = () => 'FakeToolCallingChatModel';
      return {
        model,
        responseFormat: providerStrategy({
          type: 'object',
          title: 'forecast',
          properties: { sky: { type: 'string' } },
        }),
      };
    };

    type Answer = [string | undefined, Hooks, AgentOptions?];
    const answers: Record<string, Answer> = {
      'wrapModelCall recovers from a failed model call': [
        undefined,
        {
          wrapModelCall: async (request, handler) => {
            try {
              return await handler(request);
            } catch {
              return new AIMessage('fallback');
            }
          },
        },
        {
          model: chatModel(history => {
            if (history.at(-1)?._getType() === 'tool')
              throw new Error('unavailable');
            return reply('', [10, 5], 'tool_calls', {
              name: 'get_weather',
              args: { input: 'Tokyo' },
            });
          }),
        },
      ],
      'wrapModelCall returns a cached answer without calling the model': [
        undefined,
        {
          wrapModelCall: async (request, handler) =>
            request.messages.at(-1)?._getType() === 'tool'
              ? new AIMessage('cached')
              : handler(request),
        },
      ],
      'afterModel calls a model': ['stop', { afterModel: callModel }],
      'afterAgent calls a model': ['stop', { afterAgent: callModel }],
      'wrapModelCall calls a model': [
        'stop',
        {
          wrapModelCall: async (request, handler) => {
            const response = await handler(request);
            await callModel();
            return response;
          },
        },
      ],
      'afterAgent calls a model and adds a fixed message': [
        'stop',
        {
          afterAgent: async () => {
            await callModel();
            return { messages: [new AIMessage('fixed')] };
          },
        },
      ],
      'afterAgent adds the response of its model call': [
        'length',
        {
          afterAgent: async () => ({
            messages: [await hookModel.invoke('question')],
          }),
        },
      ],
      'afterAgent removes the answer': [
        'stop',
        {
          afterAgent: async ({ messages }) => ({
            messages: [removeAnswer(messages)],
          }),
        },
      ],
      'afterAgent calls a model and replaces the answer': [
        'stop',
        {
          afterAgent: async ({ messages }) => {
            await callModel();
            return {
              messages: [removeAnswer(messages), new AIMessage('fixed')],
            };
          },
        },
      ],
      'wrapModelCall rewrites the answer and afterAgent calls a model': [
        'stop',
        { ...rewriteAnswer(true), afterAgent: callModel },
      ],
      'wrapModelCall gives the answer a new ID': ['stop', rewriteAnswer(false)],
      'wrapModelCall gives the only response a new ID': [
        'stop',
        rewriteAnswer(false),
        { model: chatModel(() => reply('sunny', [20, 7], 'stop')) },
      ],
      'afterAgent calls a model after an answer without a reason': [
        undefined,
        { afterAgent: callModel },
        { model: chatModel(() => new AIMessage('sunny')) },
      ],
      'afterAgent removes a native structured answer': [
        'stop',
        {
          afterAgent: async ({ messages }) => ({
            messages: [removeAnswer(messages)],
          }),
        },
        nativeAnswer(),
      ],
      'afterAgent removes all messages after a native structured answer': [
        'stop',
        {
          afterAgent: async () => ({
            messages: [new RemoveMessage({ id: REMOVE_ALL_MESSAGES })],
          }),
        },
        nativeAnswer(),
      ],
      'wrapModelCall gives the answer a new ID and afterAgent removes the rest':
        [
          'stop',
          {
            ...rewriteAnswer(false),
            afterAgent: async ({ messages }) => ({
              messages: messages
                .slice(0, -1)
                .map(
                  (message: BaseMessage) =>
                    new RemoveMessage({ id: message.id ?? '' })
                ),
            }),
          },
        ],
      'wrapModelCall gives the answer a new ID and afterAgent calls a model': [
        'stop',
        { ...rewriteAnswer(false), afterAgent: callModel },
      ],
      'afterAgent puts its own summary before the answer': [
        'stop',
        {
          afterAgent: async ({ messages }) => ({
            messages: [
              new RemoveMessage({ id: REMOVE_ALL_MESSAGES }),
              await hookModel.invoke('question'),
              ...messages.slice(-1),
            ],
          }),
        },
      ],
      'afterAgent calls a model after a structured response': [
        'tool_call',
        { afterAgent: callModel },
        {
          model: chatModel(() =>
            reply('', [20, 7], 'tool_calls', {
              name: 'forecast',
              args: { sky: 'sunny' },
            })
          ),
          responseFormat: toolStrategy({
            type: 'object',
            title: 'forecast',
            properties: { sky: { type: 'string' } },
          })[0],
        },
      ],
    };
    it('counts a model call once when its callbacks are bound and passed', async () => {
      const hooks: Hooks = {
        afterAgent: async () => {
          const { callbacks } = getConfig();
          await hookModel.withConfig({ callbacks }).invoke('q', { callbacks });
        },
      };
      assert.deepEqual(await run(hooks), {
        input: 1030,
        output: 512,
        finishReasons: ['stop'],
      });
    });

    for (const [name, [expected, ...options]] of Object.entries(answers)) {
      it(`reports the finish reason of the answer when ${name}`, async () => {
        const { finishReasons } = await run(...options);
        assert.deepEqual(finishReasons, expected && [expected]);
      });
    }
  });

  for (const [metadata, expected] of [
    [{ finish_reason: 'length' }, 'length'],
    [{ stop_reason: 'end_turn' }, 'stop'],
    [{ stopReason: 'max_tokens' }, 'length'],
    [{ finishReason: 'STOP' }, 'stop'],
    [{ done_reason: 'stop' }, 'stop'],
    [
      { finish_reason: 'end_turn', normalized_finish_reason: 'content_filter' },
      'content_filter',
    ],
    [
      { finish_reason: 'pause_turn', normalized_finish_reason: 'other' },
      'pause_turn',
    ],
    [{}, undefined],
  ] as const) {
    it(`reports ${expected} for a createAgent response with ${JSON.stringify(metadata)}`, async () => {
      const model = new (class extends FakeChatModel {
        override bindTools() {
          return this;
        }
        override async _generate() {
          const message = new AIMessage({
            content: 'hello',
            response_metadata: { ...metadata },
          });
          return { generations: [{ text: '', message }] };
        }
      })({});
      await createAgent({ model, tools: [] }).invoke({
        messages: [new HumanMessage('hello')],
      });
      const [span] = getTestSpans();
      assert.deepEqual(
        span.attributes['gen_ai.response.finish_reasons'],
        expected && [expected]
      );
      assert.ok(!('gen_ai.usage.input_tokens' in span.attributes));
      assert.ok(!('gen_ai.usage.output_tokens' in span.attributes));
    });
  }

  it('preserves createAgent failures, suppression, and disabled behavior', async () => {
    const failure = new TypeError('private failure');
    const model = new (class extends FakeChatModel {
      override bindTools() {
        return this;
      }
      override async _generate(): Promise<never> {
        throw failure;
      }
    })({});
    const agent = createAgent({ model, tools: [], name: 'failed' });
    const invoke = () => agent.invoke(input());
    await context.with(suppressTracing(context.active()), () =>
      assert.rejects(invoke, error => error === failure)
    );
    assert.deepEqual(getTestSpans(), []);
    await assert.rejects(invoke, error => error === failure);
    const [span] = getTestSpans();
    assert.deepEqual(span.status, { code: SpanStatusCode.ERROR });
    assert.equal(span.attributes['error.type'], 'TypeError');
    assert.ok(!JSON.stringify(span.attributes).includes(failure.message));
    instrumentation.disable();
    await assert.rejects(invoke, error => error === failure);
    assert.equal(getTestSpans().length, 1);
  });

  for (const includeAgentName of [undefined, 'inline'] as const) {
    for (const dynamic of [false, true]) {
      it(`excludes prebuilt agent model pipelines (inline=${!!includeAgentName}, dynamic=${dynamic})`, async () => {
        class Model extends FakeChatModel {
          override bindTools() {
            return this;
          }
        }
        const model = new Model({});
        const agent = createReactAgent({
          llm: dynamic ? async () => model : model,
          tools: [],
          name: 'prebuilt-agent',
          includeAgentName,
        });
        for (const configured of [
          agent,
          agent.withConfig({ runName: 'renamed' }),
        ]) {
          const result = await configured.invoke({
            messages: [new HumanMessage('hello')],
          });
          assert.equal(result.messages.at(-1)?.content, 'hello');
          for await (const chunk of await configured.stream({
            messages: [new HumanMessage('hello')],
          })) {
            assert.ok(chunk);
          }
        }
        assert.deepEqual(getTestSpans(), []);
        const result = await reader.collect();
        assert.deepEqual(
          result.resourceMetrics.scopeMetrics.flatMap(scope => scope.metrics),
          []
        );
      });
    }
  }

  for (const dynamic of [false, true]) {
    it(`preserves application compositions during prebuilt model setup and execution (dynamic=${dynamic})`, async () => {
      instrumentation.setConfig({ captureContent: 'span_only' });
      const application = () =>
        RunnableLambda.from((value: unknown) => value)
          .pipe(RunnableLambda.from((value: unknown) => value))
          .withConfig({ runName: 'agent' });
      let createdDuringSetup!: ReturnType<typeof application>;
      class Model extends FakeChatModel {
        override bindTools() {
          createdDuringSetup = application();
          return RunnableLambda.from((value: unknown) => value)
            .pipe(this)
            .withConfig({ runName: 'application-model' });
        }
        override async _generate(
          ...args: Parameters<FakeChatModel['_generate']>
        ) {
          await application().invoke('inside-model');
          return super._generate(...args);
        }
      }
      const model = new Model({});
      const agent = createReactAgent({
        llm: dynamic
          ? async () => {
              createdDuringSetup = application();
              await createdDuringSetup.invoke('inside-selector');
              return model;
            }
          : model,
        tools: [],
        includeAgentName: 'inline',
        prompt: RunnableLambda.from(
          (state: { messages: HumanMessage[] }) => state.messages
        )
          .pipe(RunnableLambda.from(messages => messages))
          .withConfig({ runName: 'application-prompt' }),
      });
      await agent.invoke({ messages: [new HumanMessage('hello')] });
      await createdDuringSetup.invoke('after-agent');
      const spans = getTestSpans();
      assert.deepEqual(
        spans.map(span => span.attributes['gen_ai.input.messages']).sort(),
        dynamic
          ? ['after-agent', 'hello', 'inside-model', 'inside-selector']
              .map(content =>
                JSON.stringify([
                  { role: 'user', parts: [{ type: 'text', content }] },
                ])
              )
              .sort()
          : ['after-agent', 'hello', 'hello', 'inside-model']
              .map(content =>
                JSON.stringify([
                  { role: 'user', parts: [{ type: 'text', content }] },
                ])
              )
              .sort()
      );
      const result = await reader.collect();
      const metrics = result.resourceMetrics.scopeMetrics.flatMap(
        scope => scope.metrics
      );
      assert.equal(metrics.length, 1);
      assert.ok(metrics[0].dataPointType === DataPointType.HISTOGRAM);
      assert.equal(
        metrics[0].dataPoints.reduce(
          (sum, point) => sum + point.value.count,
          0
        ),
        spans.length
      );
    });
  }

  it('tracks prebuilt pipelines built while disabled without hiding later application workflows', async () => {
    instrumentation.disable();
    class Model extends FakeChatModel {
      override bindTools() {
        return this;
      }
    }
    const agent = createReactAgent({
      llm: new Model({}),
      tools: [],
      includeAgentName: 'inline',
    });
    await agent.invoke({ messages: [new HumanMessage('disabled')] });
    instrumentation.enable();
    await agent.invoke({ messages: [new HumanMessage('enabled')] });
    assert.deepEqual(getTestSpans(), []);
    await RunnableLambda.from((value: string) => value)
      .pipe(RunnableLambda.from((value: string) => value))
      .invoke('application');
    assert.equal(getTestSpans().length, 1);
  });

  it('preserves compositions created in prebuilt agent callbacks', async () => {
    class Model extends FakeChatModel {
      override bindTools() {
        return this;
      }
    }
    const created: Runnable<string, string>[] = [];
    const agent = createReactAgent({ llm: new Model({}), tools: [] });
    await agent.invoke(
      { messages: [new HumanMessage('hello')] },
      {
        callbacks: [
          {
            handleChainStart() {
              created.push(
                RunnableLambda.from((value: string) => value).pipe(
                  RunnableLambda.from((value: string) => value)
                )
              );
            },
          },
        ],
      }
    );
    assert.deepEqual(getTestSpans(), []);
    assert.ok(created.length > 1);
    for (const workflow of created) await workflow.invoke('after-callback');
    assert.equal(getTestSpans().length, created.length);
  });

  it('preserves configurable-model resolution and bound application pipelines', async () => {
    class Model extends FakeChatModel {
      override bindTools() {
        return RunnableLambda.from((value: BaseLanguageModelInput) => value)
          .pipe(this)
          .withConfig({ runName: 'application-model' });
      }
    }
    const model = new Model({});
    const resolved = Promise.resolve(model);
    class ConfigurableModel extends Runnable<
      BaseLanguageModelInput,
      AIMessageChunk
    > {
      lc_namespace = ['test'];
      _queuedMethodOperations = {};
      _model() {
        return resolved;
      }
      async invoke(input: BaseLanguageModelInput) {
        return model.invoke(input);
      }
    }
    const configurable = new ConfigurableModel();
    const agent = createReactAgent({
      llm: configurable,
      tools: [],
      includeAgentName: 'inline',
    });
    assert.equal(configurable._model(), resolved);
    await agent.invoke({ messages: [new HumanMessage('hello')] });
    assert.equal(getTestSpans().length, 1);
    assert.equal(getTestSpans()[0].name, 'invoke_workflow agent');
  });

  for (const phase of ['binding', 'selection', 'execution'] as const) {
    it(`preserves prebuilt agent ${phase} errors without internal workflow telemetry`, async () => {
      const failure = new TypeError('private model failure');
      class Model extends FakeChatModel {
        override bindTools() {
          if (phase === 'binding') throw failure;
          return this;
        }
        override async _generate(
          ...args: Parameters<FakeChatModel['_generate']>
        ) {
          if (phase === 'execution') throw failure;
          return super._generate(...args);
        }
      }
      const agent = createReactAgent({
        llm:
          phase === 'selection'
            ? async () => {
                throw failure;
              }
            : new Model({}),
        tools: [],
        includeAgentName: 'inline',
      });
      await assert.rejects(
        agent.invoke({ messages: [new HumanMessage('hello')] }),
        error => error === failure
      );
      assert.deepEqual(getTestSpans(), []);
      const result = await reader.collect();
      assert.deepEqual(
        result.resourceMetrics.scopeMetrics.flatMap(scope => scope.metrics),
        []
      );
    });
  }

  it('preserves callback behavior when graph tracing is enabled', async () => {
    const operation = graph();
    const capture = async (enabled: boolean) => {
      if (enabled) instrumentation.enable();
      else instrumentation.disable();
      const events: unknown[] = [];
      await operation.invoke(input(), {
        callbacks: [
          {
            handleChainStart(
              _chain,
              _input,
              _runId,
              _parent,
              tags,
              metadata,
              _type,
              name
            ) {
              const stableMetadata = { ...metadata };
              // These namespaces contain a different generated task ID on each run.
              delete stableMetadata.checkpoint_ns;
              delete stableMetadata.langgraph_checkpoint_ns;
              delete stableMetadata.__pregel_task_id;
              events.push({ name, tags, metadata: stableMetadata });
            },
            handleChainEnd(output) {
              events.push(output);
            },
          },
        ],
      });
      return events;
    };
    const without = await capture(false);
    const withInstrumentation = await capture(true);
    assert.deepEqual(withInstrumentation, without);
  });

  it('does not serialize arbitrary graph state as messages', async () => {
    const Counter = Annotation.Root({
      count: Annotation<number>,
      secret: Annotation<string>,
    });
    const operation = new StateGraph(Counter)
      .addNode('step', state => ({ count: state.count + 1 }))
      .addEdge(START, 'step')
      .addEdge('step', END)
      .compile({ name: 'counter' });
    instrumentation.setConfig({ captureContent: 'span_only' });
    assert.deepEqual(await operation.invoke({ count: 1, secret: 'private' }), {
      count: 2,
      secret: 'private',
    });
    const [span] = getTestSpans();
    assert.equal(span.attributes['gen_ai.input.messages'], undefined);
    assert.equal(span.attributes['gen_ai.output.messages'], undefined);
  });

  it('preserves explicit graph/tool parentage without a context manager', async () => {
    const tool = new DynamicTool({
      name: 'without-context-manager',
      description: 'Offline tool',
      func: async (value, runManager) => {
        await graph('inside-tool').invoke(input(), {
          callbacks: runManager?.getChild(),
        });
        return value;
      },
    });
    const operation = new StateGraph(State)
      .addNode('step', async state => {
        await tool.invoke('hello');
        return state;
      })
      .addEdge(START, 'step')
      .addEdge('step', END)
      .compile({ name: 'parent' });
    context.disable();
    try {
      await operation.invoke(input());
      const spans = getTestSpans();
      const parent = spans.find(span => span.name === 'invoke_workflow parent');
      const child = spans.find(
        span => span.name === 'execute_tool without-context-manager'
      );
      assert.ok(parent && child);
      assert.equal(
        child.parentSpanContext?.spanId,
        parent.spanContext().spanId
      );
      const nested = spans.find(
        span => span.name === 'invoke_workflow inside-tool'
      );
      assert.ok(nested);
      assert.equal(
        nested.parentSpanContext?.spanId,
        child.spanContext().spanId
      );
    } finally {
      context.setGlobalContextManager(
        new AsyncLocalStorageContextManager().enable()
      );
    }
  });
});

/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

const assert = require('node:assert/strict');
const { context } = require('@opentelemetry/api');
const {
  AsyncLocalStorageContextManager,
} = require('@opentelemetry/context-async-hooks');
const {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} = require('@opentelemetry/sdk-trace');
const { LangChainInstrumentation } = require('../../dist/index.cjs');

async function main() {
  context.setGlobalContextManager(
    new AsyncLocalStorageContextManager().enable()
  );
  const firstExporter = new InMemorySpanExporter();
  const secondExporter = new InMemorySpanExporter();
  const firstProvider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter: firstExporter })],
  });
  const secondProvider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter: secondExporter })],
  });
  const first = new LangChainInstrumentation();
  first.setTracerProvider(firstProvider);
  const second = new LangChainInstrumentation();
  second.setTracerProvider(secondProvider);
  try {
    const modes = [process.argv[2], process.argv[2] === 'cjs' ? 'esm' : 'cjs'];
    const modules = [];
    for (const mode of modes) {
      // Exercise both an enabled-at-load and a disabled-at-load SDK copy.
      if (mode !== modes[0]) {
        first.disable();
        second.disable();
      }
      modules.push(
        mode === 'cjs'
          ? {
              graph: require('@langchain/langgraph'),
              langchain: require('langchain'),
              prebuilt: require('@langchain/langgraph/prebuilt'),
              testing: require('@langchain/core/utils/testing'),
              messages: require('@langchain/core/messages'),
            }
          : {
              graph: await import('@langchain/langgraph'),
              langchain: await import('langchain'),
              prebuilt: await import('@langchain/langgraph/prebuilt'),
              testing: await import('@langchain/core/utils/testing'),
              messages: await import('@langchain/core/messages'),
            }
      );
    }
    first.enable();
    for (const module of modules) {
      const { Annotation, StateGraph, START, END } = module.graph;
      const { createReactAgent } = module.prebuilt;
      const { FakeChatModel } = module.testing;
      const { HumanMessage } = module.messages;
      const State = Annotation.Root({ value: Annotation() });
      const nested = new StateGraph(State)
        .addNode('step', state => ({ value: state.value + 1 }))
        .addEdge(START, 'step')
        .addEdge('step', END)
        .compile({ name: 'nested-graph' });
      const graph = new StateGraph(State)
        .addNode('step', async state => {
          await Promise.resolve();
          const span = firstProvider
            .getTracer('graph-node')
            .startSpan('inside-graph');
          span.end();
          return nested.invoke(state, { runName: 'nested-graph' });
        })
        .addEdge(START, 'step')
        .addEdge('step', END)
        .compile({ name: 'loaded-graph' });
      for (const useSecond of [true, false]) {
        if (useSecond) second.enable();
        else second.disable();
        firstExporter.reset();
        secondExporter.reset();
        const observed = [];
        assert.deepEqual(
          await graph.invoke(
            { value: 1 },
            {
              callbacks: [
                {
                  handleChainStart(
                    _chain,
                    _input,
                    _runId,
                    _parent,
                    _tags,
                    _metadata,
                    _type,
                    name
                  ) {
                    observed.push(name);
                  },
                },
              ],
            }
          ),
          { value: 2 }
        );
        assert.ok(
          observed.includes('nested-graph'),
          'inherited callbacks survive across SDK module formats'
        );
        const graphExporter = useSecond ? secondExporter : firstExporter;
        const spans = [
          ...firstExporter.getFinishedSpans(),
          ...secondExporter.getFinishedSpans(),
        ];
        assert.equal(spans.length, 3);
        const graphSpan = graphExporter
          .getFinishedSpans()
          .find(span => span.name === 'invoke_workflow loaded-graph');
        assert.ok(graphSpan);
        assert.equal(
          spans.find(span => span.name === 'invoke_workflow nested-graph')
            .parentSpanContext.spanId,
          graphSpan.spanContext().spanId
        );
        assert.equal(
          spans.find(span => span.name === 'inside-graph').parentSpanContext
            .spanId,
          graphSpan.spanContext().spanId
        );
        firstExporter.reset();
        secondExporter.reset();
        class Model extends FakeChatModel {
          bindTools() {
            return this;
          }
        }
        const agent = createReactAgent({
          llm: new Model({}),
          tools: [],
          includeAgentName: 'inline',
        });
        const result = await agent.invoke({
          messages: [new HumanMessage('hello')],
        });
        assert.equal(result.messages.at(-1).content, 'hello');
        assert.deepEqual(firstExporter.getFinishedSpans(), []);
        assert.deepEqual(secondExporter.getFinishedSpans(), []);
        const local = module.langchain.createAgent({
          name: 'local',
          model: new Model({}),
          tools: [],
        });
        await local.invoke({ messages: [new HumanMessage('hello')] });
        assert.deepEqual(
          graphExporter.getFinishedSpans().map(span => span.name),
          ['invoke_agent local']
        );
        assert.deepEqual(
          (useSecond ? firstExporter : secondExporter).getFinishedSpans(),
          []
        );
      }
    }
  } finally {
    first.disable();
    second.disable();
    await firstProvider.shutdown();
    await secondProvider.shutdown();
    context.disable();
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

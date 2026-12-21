/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { instrumentation } from './load-instrumentation';
import { LangChainInstrumentation } from '../src';
import { expect } from 'expect';
import {
  context,
  diag,
  DiagLogLevel,
  metrics,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';
import {
  getTestSpans,
  resetMemoryExporter,
} from '@opentelemetry/contrib-test-utils';
import {
  RunnableLambda,
  RunnableSequence,
  RunnableMap,
} from '@langchain/core/runnables';
import type { Runnable } from '@langchain/core/runnables';
import { FakeListChatModel } from '@langchain/core/utils/testing';
import { HumanMessage } from '@langchain/core/messages';
import { ChatPromptTemplate, PromptTemplate } from '@langchain/core/prompts';
import { StringOutputParser } from '@langchain/core/output_parsers';
import {
  InMemorySpanExporter,
  SamplingDecision,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { MeterProvider } from '@opentelemetry/sdk-metrics';
import * as sinon from 'sinon';

function workflow() {
  return RunnableSequence.from([
    RunnableLambda.from((input: string) => input.toUpperCase()),
    RunnableLambda.from((input: string) => `${input}!`),
  ]).withConfig({ runName: 'greeting' });
}

function identity() {
  return RunnableSequence.from([
    RunnableLambda.from((value: unknown) => value),
    RunnableLambda.from((value: unknown) => value),
  ]);
}

function diagnostics() {
  const logger = {
    error: sinon.spy(),
    warn: sinon.spy(),
    info: sinon.spy(),
    debug: sinon.spy(),
    verbose: sinon.spy(),
  };
  diag.setLogger(logger, DiagLogLevel.ALL);
  return logger;
}

describe('LangChain non-streaming workflows', () => {
  before(function () {
    if (Number(process.versions.node.split('.')[0]) < 20) this.skip();
  });
  beforeEach(() => {
    instrumentation.setConfig({ captureContent: 'no_content' });
    instrumentation.enable();
    resetMemoryExporter();
  });
  afterEach(() => {
    instrumentation.disable();
    instrumentation.setTracerProvider(trace.getTracerProvider());
    instrumentation.setMeterProvider(metrics.getMeterProvider());
    sinon.restore();
    diag.disable();
  });

  it('traces a workflow with official conventions and no content by default', async () => {
    expect(await workflow().invoke('private input')).toBe('PRIVATE INPUT!');
    const spans = getTestSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0].name).toBe('invoke_workflow greeting');
    expect(spans[0].kind).toBe(SpanKind.INTERNAL);
    expect(spans[0].status.code).toBe(SpanStatusCode.UNSET);
    expect(spans[0].attributes).toEqual({
      'gen_ai.operation.name': 'invoke_workflow',
      'gen_ai.agent.name': 'greeting',
    });
  });

  for (const boundary of ['sequence invoke', 'sequence batch', 'map invoke']) {
    it(`omits generated workflow names for unnamed ${boundary}`, async () => {
      if (boundary === 'sequence invoke') {
        expect(await identity().invoke('input')).toBe('input');
      } else if (boundary === 'sequence batch') {
        expect(await identity().batch(['one', 'two'])).toEqual(['one', 'two']);
      } else {
        const map = RunnableMap.from({
          answer: RunnableLambda.from((value: string) => value),
        });
        expect(await map.invoke('input')).toEqual({ answer: 'input' });
      }
      expect(getTestSpans()).toHaveLength(1);
      const span = getTestSpans()[0];
      expect(span.name).toBe('invoke_workflow');
      expect(span.kind).toBe(SpanKind.INTERNAL);
      expect(span.attributes).toEqual({
        'gen_ai.operation.name': 'invoke_workflow',
      });
    });
  }

  it('preserves explicit runnable names and runName precedence', async () => {
    const sequence = RunnableSequence.from(
      [
        RunnableLambda.from((value: string) => value),
        RunnableLambda.from((value: string) => value),
      ],
      { name: 'application-sequence' }
    );
    const map = RunnableMap.from({
      answer: RunnableLambda.from((value: string) => value),
    });
    map.name = 'application-map';
    await sequence.invoke('input');
    await map.invoke('input');
    await sequence.withConfig({ runName: 'configured-name' }).invoke('input');
    await sequence.withConfig({ runName: 'configured-name' }).invoke('input', {
      runName: 'supplied-name',
    });
    await sequence.batch(['input'], { runName: 'batch-name' });
    expect(
      getTestSpans().map(span => [
        span.name,
        span.attributes['gen_ai.agent.name'],
      ])
    ).toEqual([
      ['invoke_workflow application-sequence', 'application-sequence'],
      ['invoke_workflow application-map', 'application-map'],
      ['invoke_workflow configured-name', 'configured-name'],
      ['invoke_workflow supplied-name', 'supplied-name'],
      ['invoke_workflow batch-name', 'batch-name'],
    ]);
  });

  for (const value of ['', ' \t ', null, 42, false, {}]) {
    it(`ignores empty or invalid application names (${JSON.stringify(value)})`, async () => {
      const sequence = identity();
      const options = Object.defineProperty({}, 'runName', {
        value,
        enumerable: true,
      });
      sequence.name = 'application-name';
      expect(await sequence.invoke('input', options)).toBe('input');
      expect(getTestSpans()[0].name).toBe('invoke_workflow application-name');
      expect(getTestSpans()[0].attributes['gen_ai.agent.name']).toBe(
        'application-name'
      );
      Object.defineProperty(sequence, 'name', { value });
      expect(await sequence.invoke('input', options)).toBe('input');
      expect(getTestSpans()[1].name).toBe('invoke_workflow');
      expect(getTestSpans()[1].attributes['gen_ai.agent.name']).toBeUndefined();
    });
  }

  it('trims the workflow span name without changing the agent name attribute', async () => {
    await identity().invoke('input', { runName: '  application name  ' });
    expect(getTestSpans()[0].attributes['gen_ai.agent.name']).toBe(
      '  application name  '
    );
    expect(getTestSpans()[0].name).toBe('invoke_workflow application name');
  });

  for (const runName of [undefined, 'explicit-run']) {
    it(`does not add runnable name getter or getName calls (runName=${runName})`, async () => {
      const run = async (enabled: boolean) => {
        const sequence = identity();
        const name = sinon.spy(() => 'accessor-name');
        Object.defineProperty(sequence, 'name', { get: name });
        const getName = sinon.spy(sequence, 'getName');
        if (enabled) instrumentation.enable();
        else instrumentation.disable();
        const result = await sequence.invoke('input', { runName });
        return {
          result,
          nameReads: name.callCount,
          getNameCalls: getName.callCount,
        };
      };
      const { warn } = diagnostics();
      const baseline = await run(false);
      expect(await run(true)).toEqual(baseline);
      expect(getTestSpans()).toHaveLength(1);
      expect(getTestSpans()[0].attributes['gen_ai.agent.name']).toBe(runName);
      expect(getTestSpans()[0].name).toBe(
        runName ? `invoke_workflow ${runName}` : 'invoke_workflow'
      );
      expect(
        warn.calledWith(
          sinon.match.string,
          'LangChain: omitting accessor-backed configuration attribute'
        )
      ).toBe(runName === undefined);
    });
  }

  it('does not instrument standalone lambdas, prompts, parsers or model calls', async () => {
    await RunnableLambda.from((value: string) => value).invoke('test');
    await PromptTemplate.fromTemplate('{text}').invoke({ text: 'test' });
    await new StringOutputParser().invoke('test');
    await new FakeListChatModel({ responses: ['answer'] }).invoke('question');
    expect(getTestSpans()).toHaveLength(0);
  });

  it('does not patch streaming or transform methods', async () => {
    for await (const chunk of await workflow().stream('test'))
      expect(chunk).toBe('TEST!');
    async function* input() {
      yield 'test';
    }
    for await (const chunk of identity().transform(input(), {}))
      expect(chunk).toBe('test');
    expect(getTestSpans()).toHaveLength(0);
  });

  it('does not emit spans when disabled, including a saved wrapper', async () => {
    const chain = identity();
    const invoke = chain.invoke;
    instrumentation.disable();
    expect(await invoke.call(chain, 'test')).toBe('test');
    await workflow().invoke('test');
    expect(getTestSpans()).toHaveLength(0);
  });

  it('respects tracing suppression', async () => {
    await context.with(suppressTracing(context.active()), () =>
      workflow().invoke('test')
    );
    expect(getTestSpans()).toHaveLength(0);
  });

  it('preserves user callbacks and makes the workflow active for child spans', async () => {
    const seen: string[] = [];
    const tracer = trace.getTracer('test');
    const parent = tracer.startSpan('parent');
    const chain = RunnableSequence.from([
      RunnableLambda.from(async (input: string) => {
        await Promise.resolve();
        tracer.startSpan('provider').end();
        return input;
      }),
      RunnableLambda.from((input: string) => input),
    ]);
    await context.with(trace.setSpan(context.active(), parent), () =>
      chain.invoke('test', {
        callbacks: [
          {
            handleChainStart: () => {
              seen.push('start');
            },
          },
        ],
      })
    );
    parent.end();
    const spans = getTestSpans();
    const span = spans.find(
      s => s.attributes['gen_ai.operation.name'] === 'invoke_workflow'
    )!;
    expect(span.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
    expect(
      spans.find(s => s.name === 'provider')!.parentSpanContext?.spanId
    ).toBe(span.spanContext().spanId);
    expect(seen).toHaveLength(3);
    expect(trace.getSpan(context.active())).toBeUndefined();
  });

  it('captures workflow content only when enabled and honors config resets', async () => {
    instrumentation.setConfig({ captureContent: 'span_only' });
    await workflow().invoke('hello', {
      configurable: { thread_id: 'test-thread' },
    });
    const attrs = getTestSpans()[0].attributes;
    expect(attrs['gen_ai.conversation.id']).toBe('test-thread');
    expect(JSON.parse(String(attrs['gen_ai.input.messages']))).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'hello' }] },
    ]);
    expect(JSON.parse(String(attrs['gen_ai.output.messages']))).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'HELLO!' }] },
    ]);
    instrumentation.setConfig({});
    await workflow().invoke('private');
    expect(
      getTestSpans()[1].attributes['gen_ai.input.messages']
    ).toBeUndefined();
    expect(
      getTestSpans()[1].attributes['gen_ai.output.messages']
    ).toBeUndefined();
  });

  describe('capture mode privacy at public SDK boundaries', () => {
    const key = 'OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT';
    let previous: string | undefined;
    beforeEach(() => {
      previous = process.env[key];
      delete process.env[key];
      instrumentation.disable();
    });
    afterEach(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });

    async function withCaptureConfig(
      captureContent: unknown,
      run: (instance: LangChainInstrumentation) => Promise<void>
    ) {
      const configured: LangChainInstrumentation = Reflect.construct(
        LangChainInstrumentation,
        [{ enabled: false, captureContent }]
      );
      // Use the instrumentation registered before SDK loading. Constructor
      // configuration is exercised here; fresh-instance loading is covered by
      // the Collector fixture, which initializes its instances before imports.
      instrumentation.setConfig(configured.getConfig());
      instrumentation.enable();
      try {
        await run(instrumentation);
      } finally {
        instrumentation.disable();
      }
    }

    function assertCapture(index: number, capture: boolean) {
      const attrs = getTestSpans()[index].attributes;
      for (const [key, role, content] of [
        ['gen_ai.input.messages', 'user', 'private-input'],
        ['gen_ai.output.messages', 'assistant', 'PRIVATE-INPUT!'],
      ]) {
        expect(attrs[key]).toBe(
          capture
            ? JSON.stringify([{ role, parts: [{ type: 'text', content }] }])
            : undefined
        );
      }
    }

    for (const value of [
      undefined,
      'no_content',
      'span_only',
      true,
      false,
      'true',
      'false',
      'span',
      'none',
      null,
      '',
      'private-invalid-mode',
    ]) {
      it(`captures only for canonical span_only config (${JSON.stringify(value)})`, async () => {
        await withCaptureConfig(value, async () => {
          expect(await workflow().invoke('private-input')).toBe(
            'PRIVATE-INPUT!'
          );
          expect(getTestSpans()).toHaveLength(1);
          assertCapture(0, value === 'span_only');
        });
      });
    }

    for (const [env, config, capture, resetCapture] of [
      [undefined, 'span_only', true, false],
      ['', 'span_only', true, false],
      [' \t ', 'span_only', true, false],
      [' NO_CONTENT ', undefined, false, false],
      [' SPAN_ONLY ', undefined, true, true],
      [' NO_CONTENT ', 'span_only', true, false],
      [' SPAN_ONLY ', 'no_content', false, true],
      ['true', undefined, false, false],
      ['false', undefined, false, false],
      ['span', undefined, false, false],
      ['none', undefined, false, false],
      ['private-invalid-mode', undefined, false, false],
    ] as const) {
      it(`resolves explicit config ${JSON.stringify(config)} over environment ${JSON.stringify(env)} and falls back to env on reset`, async () => {
        if (env !== undefined) process.env[key] = env;
        await withCaptureConfig(config, async instance => {
          await workflow().invoke('private-input');
          assertCapture(0, capture);
          instance.setConfig({
            captureContent: capture ? 'no_content' : 'span_only',
          });
          await workflow().invoke('private-input');
          assertCapture(1, !capture);
          instance.setConfig({});
          await workflow().invoke('private-input');
          assertCapture(2, resetCapture);
          expect(getTestSpans()).toHaveLength(3);
        });
      });
    }

    it('disables future capture for invalid JavaScript config updates', async () => {
      await withCaptureConfig('span_only', async instance => {
        for (const value of [true, false, 'true', 'false', 'span', 'none']) {
          instance.setConfig({ captureContent: 'span_only' });
          await workflow().invoke('private-input');
          assertCapture(getTestSpans().length - 1, true);
          Reflect.apply(instance.setConfig, instance, [
            { captureContent: value },
          ]);
          await workflow().invoke('private-input');
          assertCapture(getTestSpans().length - 1, false);
        }
      });
    });

    it('does not enable in-flight content when a later config enables capture', async () => {
      await withCaptureConfig('no_content', async instance => {
        let release!: (value: string) => void;
        const pending = new Promise<string>(resolve => {
          release = resolve;
        });
        const flow = RunnableSequence.from([
          RunnableLambda.from(() => pending),
          RunnableLambda.from((value: string) => value),
        ]);
        const result = flow.invoke('private-input');
        instance.setConfig({ captureContent: 'span_only' });
        release('private-output');
        expect(await result).toBe('private-output');
        expect(
          getTestSpans()[0].attributes['gen_ai.input.messages']
        ).toBeUndefined();
        expect(
          getTestSpans()[0].attributes['gen_ai.output.messages']
        ).toBeUndefined();
        await workflow().invoke('private-input');
        assertCapture(1, true);
      });
    });
  });

  for (const key of ['session_id', 'thread_id', 'conversation_id']) {
    it(`maps ${key} metadata without copying arbitrary metadata`, async () => {
      await workflow().invoke('test', {
        metadata: { [key]: 'session', private: 'not recorded' },
      });
      expect(getTestSpans()[0].attributes['gen_ai.conversation.id']).toBe(
        'session'
      );
      expect(JSON.stringify(getTestSpans()[0].attributes)).not.toContain(
        'not recorded'
      );
    });
  }

  it('preserves configurable and metadata alias precedence and effective withConfig options', async () => {
    const chain = workflow().withConfig({
      configurable: {
        thread_id: 'configured-thread',
        session_id: 'configured-session',
      },
      metadata: {
        session_id: 'metadata-session',
        thread_id: 'metadata-thread',
      },
      runName: 'configured',
    });
    await chain.invoke('input', { runName: 'supplied' });
    expect(getTestSpans()[0].name).toBe('invoke_workflow supplied');
    expect(getTestSpans()[0].attributes['gen_ai.conversation.id']).toBe(
      'configured-thread'
    );
    await workflow().invoke('input', {
      metadata: {
        session_id: 'session',
        thread_id: 'thread',
        conversation_id: 'conversation',
        unrelated: 'private',
      },
    });
    await workflow().invoke('input', { metadata: { unrelated: 'private' } });
    expect(getTestSpans()[1].attributes['gen_ai.conversation.id']).toBe(
      'session'
    );
    expect(
      getTestSpans()[2].attributes['gen_ai.conversation.id']
    ).toBeUndefined();
    expect(
      JSON.stringify(getTestSpans().map(span => span.attributes))
    ).not.toContain('private');
  });

  it('traces parallel workflows without leaking context between invocations', async () => {
    const map = RunnableMap.from({ first: workflow(), second: workflow() });
    expect(await map.invoke('hello')).toEqual({
      first: 'HELLO!',
      second: 'HELLO!',
    });
    const spans = getTestSpans();
    expect(spans).toHaveLength(3);
    const parent = spans.find(s => s.name === 'invoke_workflow')!;
    expect(parent.attributes['gen_ai.agent.name']).toBeUndefined();
    for (const child of spans.filter(s => s !== parent))
      expect(child.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
  });

  it('observes the optimized batch without replacing it with invoke calls', async () => {
    const first = RunnableLambda.from((input: string) => input.toUpperCase());
    const chain = RunnableSequence.from([
      first,
      RunnableLambda.from((input: string) => `${input}!`),
    ]);
    const batch = sinon.spy(first, 'batch');
    const options = [{ runName: 'first' }, { runName: 'second' }];
    const batchOptions = { returnExceptions: false };
    expect(await chain.batch(['one', 'two'], options, batchOptions)).toEqual([
      'ONE!',
      'TWO!',
    ]);
    expect(batch.calledOnce).toBe(true);
    expect(batch.firstCall.args[2]).toBe(batchOptions);
    expect(getTestSpans()).toHaveLength(1);
    expect(getTestSpans()[0].attributes['gen_ai.operation.name']).toBe(
      'invoke_workflow'
    );
  });

  it('lets inherited Map.batch delegate to independent invoke boundaries', async () => {
    const map = RunnableMap.from({
      value: RunnableLambda.from((value: string) => value),
    });
    expect(await map.batch(['one', 'two'])).toEqual([
      { value: 'one' },
      { value: 'two' },
    ]);
    expect(getTestSpans()).toHaveLength(2);
    expect(
      getTestSpans().every(span => span.parentSpanContext === undefined)
    ).toBe(true);
  });

  it('preserves the exact Promise subclass, receiver and arguments', async () => {
    class SDKPromise extends Promise<string> {
      marker = 'SDK promise';
    }
    const result = new SDKPromise(resolve => resolve('answer'));
    instrumentation.disable();
    const original = sinon
      .stub(RunnableSequence.prototype, 'invoke')
      .returns(result);
    instrumentation.enable();
    const chain = identity();
    const options = { runName: 'question' };
    expect(chain.invoke('question', options)).toBe(result);
    expect(await result).toBe('answer');
    expect(original.calledOnce).toBe(true);
    expect(original.firstCall.thisValue).toBe(chain);
    expect(original.firstCall.args).toEqual(['question', options]);
    expect(getTestSpans()).toHaveLength(1);
  });

  for (const kind of ['sequence', 'map'] as const) {
    it(`forwards optional invoke arguments and Promise identity for ${kind}`, async () => {
      class SDKPromise extends Promise<unknown> {}
      const output = { answer: 'unchanged' };
      const result = new SDKPromise(resolve => resolve(output));
      instrumentation.disable();
      const prototype =
        kind === 'sequence'
          ? RunnableSequence.prototype
          : RunnableMap.prototype;
      const original = sinon.stub(prototype, 'invoke').returns(result);
      instrumentation.enable();
      const runnable: Runnable<unknown, unknown> =
        kind === 'sequence'
          ? identity()
          : RunnableMap.from({
              answer: RunnableLambda.from((value: unknown) => value),
            });
      const input = { arbitrary: ['input'] };
      const options = {
        runName: 'explicit',
        metadata: { session_id: 'session' },
      };
      const calls: Parameters<typeof runnable.invoke>[] = [
        [input],
        [input, undefined],
        [input, options],
      ];
      for (const args of calls) {
        expect(runnable.invoke(...args)).toBe(result);
        expect(await result).toBe(output);
        expect(original.lastCall.thisValue).toBe(runnable);
        expect(original.lastCall.args.length).toBe(args.length);
        args.forEach((value, index) =>
          expect(original.lastCall.args[index]).toBe(value)
        );
      }
      expect(original.callCount).toBe(calls.length);
      expect(getTestSpans()).toHaveLength(calls.length);
    });
  }

  it('forwards batch argument tuples and preserves Promise subclass identity', async () => {
    class SDKPromise extends Promise<unknown[]> {}
    const output = [{ answer: 'first' }, new Error('returned SDK error')];
    const result = new SDKPromise(resolve => resolve(output));
    instrumentation.disable();
    const original = sinon
      .stub(RunnableSequence.prototype, 'batch')
      .returns(result);
    instrumentation.enable();
    const runnable = identity();
    const inputs = [{ arbitrary: 'input' }, { arbitrary: 'second' }];
    const options = {
      runName: 'batch-name',
      metadata: { session_id: 'batch-session' },
    };
    const perInput = [
      { runName: 'first', configurable: { thread_id: 'first-session' } },
      { runName: 'second', configurable: { thread_id: 'second-session' } },
    ];
    const batchOptions = { returnExceptions: true, maxConcurrency: 2 };
    const calls: Parameters<typeof runnable.batch>[] = [
      [inputs],
      [inputs, undefined],
      [inputs, options],
      [inputs, perInput],
      [inputs, undefined, batchOptions],
      [inputs, options, { returnExceptions: false }],
      [inputs, perInput, batchOptions],
      [inputs, undefined, undefined],
    ];
    for (const args of calls) {
      expect(runnable.batch(...args)).toBe(result);
      expect(await result).toBe(output);
      expect(original.lastCall.thisValue).toBe(runnable);
      expect(original.lastCall.args.length).toBe(args.length);
      args.forEach((value, index) =>
        expect(original.lastCall.args[index]).toBe(value)
      );
      const span = getTestSpans().at(-1)!;
      expect(span.attributes['gen_ai.agent.name']).toBe(
        args[1] === options ? 'batch-name' : undefined
      );
      expect(span.attributes['gen_ai.conversation.id']).toBe(
        args[1] === options ? 'batch-session' : undefined
      );
    }
    expect(original.callCount).toBe(calls.length);
    expect(getTestSpans()).toHaveLength(calls.length);
  });

  it('retains typed SDK outputs and returnExceptions overload behavior', async () => {
    const failure = new TypeError('private batch failure');
    const runnable = RunnableSequence.from<{ text: string }, string>([
      RunnableLambda.from((input: { text: string }) => input.text),
      RunnableLambda.from((text: string) => {
        if (text === 'fail') throw failure;
        return text.toUpperCase();
      }),
    ]);
    const options = { maxConcurrency: 1 };
    const invoke: Promise<string> = runnable.invoke({ text: 'one' }, options);
    const defaultBatch: Promise<string[]> = runnable.batch([{ text: 'two' }]);
    const successfulBatch: Promise<string[]> = runnable.batch(
      [{ text: 'three' }],
      [options],
      { returnExceptions: false }
    );
    expect(await invoke).toBe('ONE');
    expect(await defaultBatch).toEqual(['TWO']);
    expect(await successfulBatch).toEqual(['THREE']);
    const run = (enabled: boolean) => {
      if (enabled) instrumentation.enable();
      else instrumentation.disable();
      const result: Promise<(string | Error)[]> = runnable.batch(
        [{ text: 'ok' }, { text: 'fail' }],
        options,
        { returnExceptions: true }
      );
      return result;
    };
    const baseline = await run(false);
    const instrumented = await run(true);
    expect(instrumented).toEqual(baseline);
    expect(baseline).toEqual(['OK', failure]);
    expect(baseline[1]).toBe(failure);
    expect(instrumented[1]).toBe(failure);
    await expect(
      runnable.batch([{ text: 'fail' }], options, { returnExceptions: false })
    ).rejects.toBe(failure);
  });

  for (const synchronous of [false, true]) {
    it(`preserves batch failures and exactly-once completion (synchronous=${synchronous})`, async () => {
      const failure = new TypeError('private batch error');
      instrumentation.disable();
      const original = sinon
        .stub(RunnableSequence.prototype, 'batch')
        .callsFake(() => {
          if (synchronous) throw failure;
          return Promise.reject(failure);
        });
      instrumentation.enable();
      const runnable = identity();
      const inputs = ['input'];
      const batchOptions = { returnExceptions: true };
      if (synchronous) {
        expect(() => runnable.batch(inputs, undefined, batchOptions)).toThrow(
          failure
        );
      } else {
        await expect(
          runnable.batch(inputs, undefined, batchOptions)
        ).rejects.toBe(failure);
      }
      expect(original.calledOnce).toBe(true);
      expect(original.firstCall.thisValue).toBe(runnable);
      expect(original.firstCall.args).toHaveLength(3);
      expect(original.firstCall.args[0]).toBe(inputs);
      expect(original.firstCall.args[1]).toBeUndefined();
      expect(original.firstCall.args[2]).toBe(batchOptions);
      expect(getTestSpans()).toHaveLength(1);
      expect(getTestSpans()[0].status).toEqual({ code: SpanStatusCode.ERROR });
      expect(getTestSpans()[0].attributes['error.type']).toBe('TypeError');
      expect(getTestSpans()[0].events).toEqual([]);
    });
  }

  for (const capture of [false, true]) {
    for (const synchronous of [false, true]) {
      it(`preserves failures without message or stack (capture=${capture}, synchronous=${synchronous})`, async () => {
        instrumentation.setConfig({
          captureContent: capture ? 'span_only' : 'no_content',
        });
        const error = new TypeError('private failure');
        instrumentation.disable();
        const original = sinon
          .stub(RunnableSequence.prototype, 'invoke')
          .callsFake(() => {
            if (synchronous) throw error;
            return Promise.reject(error);
          });
        instrumentation.enable();
        const chain = identity();
        if (synchronous) expect(() => chain.invoke('input')).toThrow(error);
        else await expect(chain.invoke('input')).rejects.toBe(error);
        expect(original.calledOnce).toBe(true);
        const span = getTestSpans()[0];
        expect(span.status).toEqual({ code: SpanStatusCode.ERROR });
        expect(span.attributes['error.type']).toBe('TypeError');
        expect(span.events).toHaveLength(0);
        expect(span.attributes['gen_ai.output.messages']).toBeUndefined();
        expect(JSON.stringify(span.attributes)).not.toContain(
          'private failure'
        );
      });
    }
  }

  for (const error of [
    undefined,
    'private thrown string',
    { message: 'private object' },
  ]) {
    it(`preserves non-Error throws (${typeof error}) with a bounded classification`, async () => {
      instrumentation.disable();
      sinon
        .stub(RunnableSequence.prototype, 'invoke')
        .callsFake(() => Promise.reject(error));
      instrumentation.enable();
      await expect(identity().invoke('input')).rejects.toBe(error);
      const span = getTestSpans()[0];
      expect(span.status).toEqual({ code: SpanStatusCode.ERROR });
      expect(span.attributes['error.type']).toBe('_OTHER');
      expect(span.events).toEqual([]);
    });
  }

  it('contains malicious error getters and never reads the original message or stack', async () => {
    const name = sinon.stub().throws(new Error('private name getter'));
    const sensitive = sinon.stub().throws(new Error('private message getter'));
    const error = new Error();
    Object.defineProperties(error, {
      // Node 20 materializes lazy Error.stack when replacing it. Do this before
      // installing getters that must only be observed by the instrumentation.
      stack: { get: sensitive },
      name: { get: name },
      message: { get: sensitive },
      code: { get: sensitive },
    });
    expect(name.called).toBe(false);
    expect(sensitive.called).toBe(false);
    const { warn } = diagnostics();
    instrumentation.disable();
    sinon
      .stub(RunnableSequence.prototype, 'invoke')
      .callsFake(() => Promise.reject(error));
    instrumentation.enable();
    await expect(identity().invoke('input')).rejects.toBe(error);
    expect(name.calledOnce).toBe(true);
    expect(sensitive.called).toBe(false);
    expect(
      warn.calledWith(
        sinon.match.string,
        'LangChain: could not classify operation failure'
      )
    ).toBe(true);
    expect(getTestSpans()[0].status).toEqual({ code: SpanStatusCode.ERROR });
    expect(getTestSpans()[0].attributes['error.type']).toBe('_OTHER');
  });

  it('preserves AbortSignal cancellation errors', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      workflow().invoke('test', { signal: controller.signal })
    ).rejects.toBe(controller.signal.reason);
    expect(getTestSpans()).toHaveLength(1);
    expect(getTestSpans()[0].attributes['error.type']).toBe('AbortError');
  });

  it('keeps concurrent calls parented to their own active contexts', async () => {
    const tracer = trace.getTracer('test');
    const parents = [tracer.startSpan('first'), tracer.startSpan('second')];
    const chain = workflow();
    await Promise.all(
      parents.map(parent =>
        context.with(trace.setSpan(context.active(), parent), () =>
          chain.invoke('test')
        )
      )
    );
    expect(getTestSpans()).toHaveLength(2);
    expect(
      new Set(getTestSpans().map(s => s.parentSpanContext?.spanId))
    ).toEqual(new Set(parents.map(parent => parent.spanContext().spanId)));
    parents.forEach(parent => parent.end());
  });

  it('keeps enable and disable idempotent and completes in-flight work with its captured config', async () => {
    let release!: (value: string) => void;
    const pending = new Promise<string>(resolve => {
      release = resolve;
    });
    const chain = RunnableSequence.from([
      RunnableLambda.from(() => pending),
      RunnableLambda.from((value: string) => value),
    ]);
    instrumentation.setConfig({ captureContent: 'span_only' });
    instrumentation.enable();
    instrumentation.enable();
    const result = chain.invoke('hello');
    instrumentation.setConfig({});
    instrumentation.disable();
    instrumentation.disable();
    release('answer');
    expect(await result).toBe('answer');
    expect(getTestSpans()).toHaveLength(1);
    expect(
      getTestSpans()[0].attributes['gen_ai.output.messages']
    ).toBeDefined();
    await workflow().invoke('disabled');
    expect(getTestSpans()).toHaveLength(1);
    instrumentation.enable();
    await workflow().invoke('enabled');
    expect(getTestSpans()).toHaveLength(2);
    expect(
      getTestSpans()[1].attributes['gen_ai.output.messages']
    ).toBeUndefined();
  });

  it('keeps configured stages as siblings', async () => {
    const outer = RunnableSequence.from(
      [
        identity().withConfig({ runName: 'first' }),
        identity().withConfig({ runName: 'second' }),
      ],
      { name: 'outer' }
    );
    expect(await outer.invoke('question')).toBe('question');
    const spans = getTestSpans();
    expect(spans).toHaveLength(3);
    const parent = spans.find(span => span.name === 'invoke_workflow outer')!;
    for (const name of ['first', 'second'])
      expect(
        spans.find(span => span.name === `invoke_workflow ${name}`)
          ?.parentSpanContext?.spanId
      ).toBe(parent.spanContext().spanId);
  });

  it('records recovered recursive workflow failures as distinct spans', async () => {
    const error = new TypeError('inner failure');
    const chain: Runnable<string, string> = RunnableSequence.from([
      RunnableLambda.from(async (value: string) => {
        if (value === 'inner') throw error;
        await expect(chain.invoke('inner', { runName: 'inner' })).rejects.toBe(
          error
        );
        return 'recovered';
      }),
      RunnableLambda.from((value: string) => value),
    ]);
    expect(await chain.invoke('outer', { runName: 'outer' })).toBe('recovered');
    const spans = getTestSpans();
    expect(spans.map(span => span.name)).toEqual([
      'invoke_workflow inner',
      'invoke_workflow outer',
    ]);
    expect(spans[0].status).toEqual({ code: SpanStatusCode.ERROR });
    expect(spans[0].attributes['error.type']).toBe('TypeError');
    expect(spans[0].parentSpanContext?.spanId).toBe(
      spans[1].spanContext().spanId
    );
    expect(spans[1].status.code).toBe(SpanStatusCode.UNSET);
  });

  for (const withCallbacks of [false, true]) {
    for (const kind of ['sequence', 'map']) {
      it(`preserves nested ${kind} workflow boundaries (callbacks=${withCallbacks})`, async () => {
        const tracer = trace.getTracer('test');
        const leaf = RunnableLambda.from((value: string) => {
          tracer.startSpan('application-leaf').end();
          return value.toUpperCase();
        }).withConfig({ runName: 'standalone-lambda' });
        const inner: Runnable<string, unknown> = (
          kind === 'sequence'
            ? RunnableSequence.from([
                RunnableLambda.from((value: string) => value),
                leaf,
              ])
            : RunnableMap.from<string, { answer: string }>({ answer: leaf })
        ).withConfig({ runName: 'inner' });
        const outer = RunnableSequence.from<string, unknown>([
          RunnableLambda.from((value: string) => value),
          inner,
        ]).withConfig({ runName: 'outer' });
        const parent = tracer.startSpan('request');
        expect(
          await context.with(trace.setSpan(context.active(), parent), () =>
            outer.invoke('test', withCallbacks ? { callbacks: [] } : undefined)
          )
        ).toEqual(kind === 'sequence' ? 'TEST' : { answer: 'TEST' });
        parent.end();
        const spans = getTestSpans();
        const innerName = withCallbacks ? 'inner' : 'outer';
        expect(spans.map(span => span.name).sort()).toEqual([
          'application-leaf',
          `invoke_workflow ${innerName}`,
          'invoke_workflow outer',
          'request',
        ]);
        const outerSpan = spans.find(
          span => span.parentSpanContext?.spanId === parent.spanContext().spanId
        )!;
        const innerSpan = spans.find(
          span =>
            span.parentSpanContext?.spanId === outerSpan.spanContext().spanId
        )!;
        expect(outerSpan.name).toBe('invoke_workflow outer');
        expect(innerSpan.name).toBe(`invoke_workflow ${innerName}`);
        expect(
          spans.find(span => span.name === 'application-leaf')!
            .parentSpanContext?.spanId
        ).toBe(innerSpan.spanContext().spanId);
        expect(trace.getSpan(context.active())).toBeUndefined();
      });
    }
  }

  it('excludes internal graph adapters without executing failed calls twice', () => {
    instrumentation.disable();
    const failure = new Error('internal error');
    const original = sinon
      .stub(RunnableSequence.prototype, 'invoke')
      .throws(failure);
    instrumentation.enable();
    const chain = identity();
    chain.omitSequenceTags = true;
    expect(() => chain.invoke('test')).toThrow(failure);
    expect(original.calledOnce).toBe(true);
    expect(getTestSpans()).toHaveLength(0);
  });

  it('preserves legacy function-call content at a public workflow boundary', async () => {
    instrumentation.setConfig({ captureContent: 'span_only' });
    const message = {
      role: 'assistant',
      content: '',
      additional_kwargs: {
        function_call: { name: 'echo', args: '{"text":"answer"}' },
      },
    };
    await identity().invoke([message]);
    for (const key of ['gen_ai.input.messages', 'gen_ai.output.messages']) {
      expect(
        JSON.parse(String(getTestSpans()[0].attributes[key]))[0].parts[1]
      ).toEqual({
        type: 'tool_call',
        name: 'echo',
        arguments: { text: 'answer' },
      });
    }
  });

  it('snapshots nested workflow input before the SDK changes it', async () => {
    instrumentation.setConfig({ captureContent: 'span_only' });
    const args = { text: 'before' };
    const bytes = Buffer.from([255, 1, 255]).subarray(1, 2);
    class ProviderData {
      privateValue = 'not exported';
      toJSON() {
        return { text: args.text };
      }
    }
    const input = [
      {
        role: 'assistant',
        content: [
          { type: 'tool_call', args },
          { type: 'blob', modality: 'image', content: bytes },
          { type: 'custom', data: new ProviderData() },
        ],
      },
    ];
    const flow = RunnableSequence.from([
      RunnableLambda.from(() => {
        args.text = 'after';
        bytes[0] = 2;
        return input;
      }),
      RunnableLambda.from(value => value),
    ]);
    expect(await flow.invoke(input)).toBe(input);
    const { attributes } = getTestSpans()[0];
    for (const [direction, text, binary] of [
      ['input', 'before', 'AQ=='],
      ['output', 'after', 'Ag=='],
    ]) {
      expect(
        JSON.parse(String(attributes[`gen_ai.${direction}.messages`]))
      ).toEqual([
        {
          role: 'assistant',
          parts: [
            { type: 'tool_call', arguments: { text } },
            { type: 'blob', modality: 'image', content: binary },
            { type: 'custom', data: { text } },
          ],
        },
      ]);
    }
  });

  it('omits unserializable messages without losing the span or SDK result', async () => {
    instrumentation.setConfig({ captureContent: 'span_only' });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const value of [
      circular,
      BigInt(42),
      {
        toJSON() {
          throw new Error('invalid JSON');
        },
      },
    ]) {
      resetMemoryExporter();
      const input = [{ role: 'user', content: [{ type: 'custom', value }] }];
      expect(await identity().invoke(input)).toBe(input);
      const [span] = getTestSpans();
      expect(span.status.code).toBe(SpanStatusCode.UNSET);
      expect(span.attributes['gen_ai.input.messages']).toBeUndefined();
      expect(span.attributes['gen_ai.output.messages']).toBeUndefined();
    }
  });

  for (const capture of [false, true]) {
    it(`captures public prompt values and string message arrays (capture=${capture})`, async () => {
      instrumentation.setConfig({
        captureContent: capture ? 'span_only' : 'no_content',
      });
      const flow = RunnableSequence.from([
        RunnableLambda.from((input: unknown) => input),
        new FakeListChatModel({ responses: ['answer'] }),
      ]);
      for (const [input, expected] of [
        [
          await PromptTemplate.fromTemplate('Question: {question}').invoke({
            question: 'hello',
          }),
          ['Question: hello'],
        ],
        [
          await ChatPromptTemplate.fromMessages([
            ['human', 'Question: {question}'],
          ]).invoke({ question: 'hello' }),
          ['Question: hello'],
        ],
        [
          ['human', 'question'],
          ['human', 'question'],
        ],
        [[['human', 'question']], ['question']],
        [
          ['first', new HumanMessage('second'), ['human', 'third']],
          ['first', 'second', 'third'],
        ],
      ] as const) {
        resetMemoryExporter();
        expect((await flow.invoke(input)).content).toBe('answer');
        const spans = getTestSpans();
        expect(spans).toHaveLength(1);
        expect(spans[0].attributes['gen_ai.input.messages']).toBe(
          capture
            ? JSON.stringify(
                expected.map(content => ({
                  role: 'user',
                  parts: [{ type: 'text', content }],
                }))
              )
            : undefined
        );
        if (!capture)
          expect(spans[0].attributes['gen_ai.output.messages']).toBeUndefined();
      }
    });
  }

  it('preserves SDK results while omitting invalid binary content from telemetry', async () => {
    instrumentation.setConfig({ captureContent: 'span_only' });
    const { debug } = diagnostics();
    const input = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'retained' },
          { type: 'image', base64: 'private-invalid-encoding' },
          {
            type: 'image_url',
            image_url: 'data:image/png;base64,private-invalid-encoding',
          },
          { type: 'audio', base64: 'aGVsbG8' },
        ],
      },
    ];
    expect(await identity().invoke(input)).toBe(input);
    const span = getTestSpans()[0];
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
    for (const key of ['gen_ai.input.messages', 'gen_ai.output.messages']) {
      expect(JSON.parse(String(span.attributes[key]))).toEqual([
        {
          role: 'user',
          parts: [
            { type: 'text', content: 'retained' },
            { type: 'blob', modality: 'audio', content: 'aGVsbG8=' },
          ],
        },
      ]);
    }
    expect(
      debug.withArgs(
        sinon.match.string,
        'LangChain: omitting invalid base64 content'
      ).callCount
    ).toBe(4);
    expect(JSON.stringify(debug.args)).not.toContain(
      'private-invalid-encoding'
    );
    expect(JSON.stringify(span.attributes)).not.toContain(
      'private-invalid-encoding'
    );
    expect(input[0].content[1].base64).toBe('private-invalid-encoding');
  });

  it('contains content extraction failures without changing SDK results', async () => {
    instrumentation.setConfig({ captureContent: 'span_only' });
    const { debug } = diagnostics();
    const failure = new Error('private getter');
    const input = Object.defineProperty({}, 'toChatMessages', {
      get() {
        throw failure;
      },
    });
    const output = Object.defineProperty({}, 'messages', {
      get() {
        throw failure;
      },
    });
    instrumentation.disable();
    const original = sinon
      .stub(RunnableSequence.prototype, 'invoke')
      .resolves(output);
    instrumentation.enable();
    expect(await identity().invoke(input)).toBe(output);
    expect(original.calledOnce).toBe(true);
    expect(getTestSpans()).toHaveLength(1);
    expect(
      getTestSpans()[0].attributes['gen_ai.input.messages']
    ).toBeUndefined();
    expect(
      getTestSpans()[0].attributes['gen_ai.output.messages']
    ).toBeUndefined();
    expect(
      debug.calledWith(
        sinon.match.string,
        'LangChain: failed to normalize messages'
      )
    ).toBe(true);
    expect(JSON.stringify(debug.args)).not.toContain('private getter');
  });

  it('omits unobservable metadata without invoking its getter or replacing the SDK call', async () => {
    const { warn } = diagnostics();
    let reads = 0;
    const options = Object.defineProperty({}, 'metadata', {
      get() {
        reads++;
        throw new Error('private getter');
      },
    });
    instrumentation.disable();
    const original = sinon
      .stub(RunnableSequence.prototype, 'invoke')
      .resolves('answer');
    instrumentation.enable();
    expect(await identity().invoke('input', options)).toBe('answer');
    expect(original.calledOnce).toBe(true);
    expect(original.firstCall.args[1]).toBe(options);
    expect(reads).toBe(0);
    expect(getTestSpans()).toHaveLength(1);
    expect(
      getTestSpans()[0].attributes['gen_ai.conversation.id']
    ).toBeUndefined();
    expect(warn.called).toBe(true);
    expect(JSON.stringify(warn.args)).not.toContain('private getter');
  });

  it('honors explicitly supplied and subsequently replaced tracer providers', async () => {
    await workflow().invoke('global');
    const providers: TracerProvider[] = [];
    try {
      for (let index = 0; index < 2; index++) {
        const exporter = new InMemorySpanExporter();
        const provider = new TracerProvider({
          spanProcessors: [new SimpleSpanProcessor({ exporter })],
        });
        providers.push(provider);
        instrumentation.setTracerProvider(provider);
        await workflow().invoke('local');
        expect(exporter.getFinishedSpans()).toHaveLength(1);
        expect(exporter.getFinishedSpans()[0].instrumentationScope.name).toBe(
          instrumentation.instrumentationName
        );
      }
      expect(getTestSpans()).toHaveLength(1);
    } finally {
      instrumentation.setTracerProvider(trace.getTracerProvider());
      await Promise.all(providers.map(provider => provider.shutdown()));
    }
  });

  it('only records workflow durations when meter providers change', async () => {
    for (let index = 0; index < 2; index++) {
      const provider = new MeterProvider();
      const meter = provider.getMeter(`workflow-test-${index}`);
      const record = sinon.spy();
      const otherRecord = sinon.spy();
      const create = sinon.stub(meter, 'createHistogram').returns({
        record: otherRecord,
      });
      create.withArgs('gen_ai.invoke_agent.duration').returns({ record });
      const getMeter = sinon.stub().returns(meter);
      instrumentation.setMeterProvider({ getMeter });
      try {
        await workflow().invoke('test');
        await workflow().batch(['one', 'two']);
        const failure = new Error('private error');
        const broken = RunnableSequence.from([
          RunnableLambda.from(() => {
            throw failure;
          }),
          RunnableLambda.from(value => value),
        ]);
        await expect(broken.invoke('input')).rejects.toBe(failure);
        expect(otherRecord.called).toBe(false);
        expect(getMeter.args).toContainEqual([
          instrumentation.instrumentationName,
          instrumentation.instrumentationVersion,
          { schemaUrl: getTestSpans().at(-1)!.instrumentationScope.schemaUrl },
        ]);
        expect(record.callCount).toBe(3);
      } finally {
        await provider.shutdown();
      }
    }
  });

  it('supplies workflow name, kind, parent and initial attributes to the sampler', async () => {
    const shouldSample = sinon
      .stub()
      .returns({ decision: SamplingDecision.RECORD_AND_SAMPLED });
    const exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({
      sampler: { shouldSample, toString: () => 'workflow-test-sampler' },
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    });
    const parent = trace.getTracer('test').startSpan('request');
    instrumentation.setTracerProvider(provider);
    instrumentation.setConfig({ captureContent: 'span_only' });
    try {
      await context.with(trace.setSpan(context.active(), parent), () =>
        workflow().invoke('hello', { configurable: { thread_id: 'thread' } })
      );
      expect(shouldSample.calledOnce).toBe(true);
      const [ctx, , name, kind, attributes] = shouldSample.firstCall.args;
      expect(trace.getSpan(ctx)).toBe(parent);
      expect(name).toBe('invoke_workflow greeting');
      expect(kind).toBe(SpanKind.INTERNAL);
      expect(attributes).toMatchObject({
        'gen_ai.operation.name': 'invoke_workflow',
        'gen_ai.agent.name': 'greeting',
        'gen_ai.conversation.id': 'thread',
      });
      expect(attributes['gen_ai.input.messages']).toBeUndefined();
      expect(exporter.getFinishedSpans()).toHaveLength(1);
    } finally {
      parent.end();
      instrumentation.setTracerProvider(trace.getTracerProvider());
      await provider.shutdown();
    }
  });

  it('finishes in-flight spans with their original provider and capture mode', async () => {
    const exporters = [new InMemorySpanExporter(), new InMemorySpanExporter()];
    const providers = exporters.map(
      exporter =>
        new TracerProvider({
          spanProcessors: [new SimpleSpanProcessor({ exporter })],
        })
    );
    let release!: (value: string) => void;
    const pending = new Promise<string>(resolve => {
      release = resolve;
    });
    const chain = RunnableSequence.from([
      RunnableLambda.from(() => pending),
      RunnableLambda.from((value: string) => value),
    ]);
    try {
      instrumentation.setTracerProvider(providers[0]);
      instrumentation.setConfig({ captureContent: 'span_only' });
      const first = chain.invoke('private-input');
      instrumentation.setTracerProvider(providers[1]);
      instrumentation.setConfig({ captureContent: 'no_content' });
      release('private-output');
      expect(await first).toBe('private-output');
      await workflow().invoke('private-input');
      for (const exporter of exporters)
        expect(exporter.getFinishedSpans()).toHaveLength(1);
      expect(
        JSON.parse(
          String(
            exporters[0].getFinishedSpans()[0].attributes[
              'gen_ai.output.messages'
            ]
          )
        )
      ).toEqual([
        {
          role: 'assistant',
          parts: [{ type: 'text', content: 'private-output' }],
        },
      ]);
      expect(
        exporters[1].getFinishedSpans()[0].attributes['gen_ai.output.messages']
      ).toBeUndefined();
      expect(
        exporters[1].getFinishedSpans()[0].attributes['gen_ai.input.messages']
      ).toBeUndefined();
    } finally {
      release('private-output');
      instrumentation.setTracerProvider(trace.getTracerProvider());
      await Promise.all(providers.map(provider => provider.shutdown()));
    }
  });

  it('contains span-processor failures without changing results or creating unhandled rejections', async () => {
    const provider = new TracerProvider({
      spanProcessors: [
        {
          onStart() {},
          onEnd() {
            throw new Error('processor failure');
          },
          async forceFlush() {},
          async shutdown() {},
        },
      ],
    });
    instrumentation.setTracerProvider(provider);
    const rejections: unknown[] = [];
    const onRejection = (error: unknown) => rejections.push(error);
    process.on('unhandledRejection', onRejection);
    try {
      expect(await workflow().invoke('ok')).toBe('OK!');
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(rejections).toHaveLength(0);
    } finally {
      process.removeListener('unhandledRejection', onRejection);
      instrumentation.setTracerProvider(trace.getTracerProvider());
      await provider.shutdown();
    }
  });
});

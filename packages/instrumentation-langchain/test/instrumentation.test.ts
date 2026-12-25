/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { LangChainInstrumentation } from '../src';
import type { LangChainInstrumentationConfig } from '../src';
import { markAgentGraph } from '../src/internal-workflows';
import { diag, DiagLogLevel } from '@opentelemetry/api';
import {
  isWrapped,
  type InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  getTestSpans,
  resetMemoryExporter,
} from '@opentelemetry/contrib-test-utils';
import { expect } from 'expect';
import * as sinon from 'sinon';
import { normalize } from 'node:path';

class TestInstrumentation extends LangChainInstrumentation {
  declare definitions: InstrumentationNodeModuleDefinition[];
  protected override init() {
    this.definitions = super.init();
    return this.definitions;
  }
}

function runnableModule() {
  return {
    RunnableSequence: class {
      invoke(value: unknown) {
        return value;
      }
      batch(value: unknown) {
        return value;
      }
      stream() {}
      transform() {}
    },
    RunnableMap: class {
      invoke(value: unknown) {
        return value;
      }
      stream() {}
      transform() {}
    },
  };
}

describe('LangChainInstrumentation', () => {
  let instrumentation: LangChainInstrumentation;
  const key = 'OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT';
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env[key];
    delete process.env[key];
    instrumentation = new LangChainInstrumentation();
  });

  afterEach(() => {
    instrumentation.disable();
    diag.disable();
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });

  it('patches every loaded module copy without touching streaming methods', () => {
    const instance = new TestInstrumentation({ enabled: false });
    expect(instance.instrumentationName).toBe(
      '@opentelemetry/instrumentation-langchain'
    );
    expect(instance.definitions.map(definition => definition.name)).toEqual([
      '@langchain/core',
      '@langchain/classic',
      'langchain',
      '@langchain/langgraph',
    ]);
    expect(instance.definitions[0].files.map(file => file.name)).toEqual([
      normalize('@langchain/core/dist/runnables/base.cjs'),
      normalize('@langchain/core/dist/runnables/config.cjs'),
      normalize('@langchain/core/dist/runnables/history.cjs'),
      normalize('@langchain/core/dist/runnables/passthrough.cjs'),
      normalize('@langchain/core/dist/language_models/chat_models.cjs'),
      normalize('@langchain/core/dist/language_models/structured_output.cjs'),
      normalize('@langchain/core/dist/tools/index.cjs'),
      normalize('@langchain/core/dist/callbacks/manager.cjs'),
      normalize('@langchain/core/dist/vectorstores.cjs'),
      normalize('@langchain/core/dist/runnables/base.js'),
      normalize('@langchain/core/dist/runnables/config.js'),
      normalize('@langchain/core/dist/runnables/history.js'),
      normalize('@langchain/core/dist/runnables/passthrough.js'),
      normalize('@langchain/core/dist/language_models/chat_models.js'),
      normalize('@langchain/core/dist/language_models/structured_output.js'),
      normalize('@langchain/core/dist/tools/index.js'),
      normalize('@langchain/core/dist/callbacks/manager.js'),
      normalize('@langchain/core/dist/vectorstores.js'),
    ]);
    const file = instance.definitions[0].files.find(file =>
      file.name.endsWith('base.cjs')
    )!;
    const modules = [runnableModule(), runnableModule(), runnableModule()];
    const originals = modules.map(copy => ({
      invoke: copy.RunnableSequence.prototype.invoke,
      batch: copy.RunnableSequence.prototype.batch,
      map: copy.RunnableMap.prototype.invoke,
      stream: copy.RunnableSequence.prototype.stream,
      transform: copy.RunnableMap.prototype.transform,
    }));
    try {
      instance.enable();
      for (const copy of modules.slice(0, 2)) {
        file.moduleExports = copy;
        file.patch(copy);
      }
      instance.disable();
      file.moduleExports = modules[2];
      for (let cycle = 0; cycle < 2; cycle++) {
        instance.enable();
        instance.enable();
        resetMemoryExporter();
        for (const [index, copy] of modules.entries()) {
          const invoke = copy.RunnableSequence.prototype.invoke;
          const batchMethod = copy.RunnableSequence.prototype.batch;
          const map = copy.RunnableMap.prototype.invoke;
          file.patch(copy);
          file.patch(copy);
          expect(copy.RunnableSequence.prototype.invoke).toBe(invoke);
          expect(copy.RunnableSequence.prototype.batch).toBe(batchMethod);
          expect(copy.RunnableMap.prototype.invoke).toBe(map);
          expect(invoke).not.toBe(originals[index].invoke);
          expect(batchMethod).not.toBe(originals[index].batch);
          expect(map).not.toBe(originals[index].map);
          expect(copy.RunnableSequence.prototype.stream).toBe(
            originals[index].stream
          );
          expect(copy.RunnableMap.prototype.transform).toBe(
            originals[index].transform
          );
          const result = { answer: 'same object' };
          expect(new copy.RunnableSequence().invoke(result)).toBe(result);
          const batch = [result];
          expect(new copy.RunnableSequence().batch(batch)).toBe(batch);
          expect(new copy.RunnableMap().invoke(result)).toBe(result);
        }
        expect(getTestSpans()).toHaveLength(modules.length * 3);
        instance.disable();
        instance.disable();
        for (const [index, copy] of modules.entries()) {
          expect(copy.RunnableSequence.prototype.invoke).toBe(
            originals[index].invoke
          );
          expect(copy.RunnableSequence.prototype.batch).toBe(
            originals[index].batch
          );
          expect(copy.RunnableMap.prototype.invoke).toBe(originals[index].map);
        }
      }
    } finally {
      instance.disable();
    }
  });

  for (const firstDisabled of [0, 1]) {
    it(`keeps shared workflow patches active when instance ${firstDisabled + 1} is disabled first`, () => {
      const instances = [
        new TestInstrumentation({ enabled: false }),
        new TestInstrumentation({
          enabled: false,
          captureContent: 'span_only',
        }),
      ];
      const copy = runnableModule();
      const methods = () => [
        copy.RunnableSequence.prototype.invoke,
        copy.RunnableSequence.prototype.batch,
        copy.RunnableMap.prototype.invoke,
      ];
      const originals = methods();
      const check = (owner?: number) => {
        resetMemoryExporter();
        expect(new copy.RunnableSequence().invoke('input')).toBe('input');
        const batch = ['input'];
        expect(new copy.RunnableSequence().batch(batch)).toBe(batch);
        expect(new copy.RunnableMap().invoke('input')).toBe('input');
        const spans = getTestSpans();
        expect(spans).toHaveLength(owner === undefined ? 0 : 3);
        for (const span of spans) {
          expect('gen_ai.input.messages' in span.attributes).toBe(owner === 1);
        }
      };
      try {
        for (const instance of instances) {
          instance.enable();
          const file = instance.definitions[0].files[0];
          file.moduleExports = copy;
          file.patch(copy);
        }
        for (let cycle = 0; cycle < 2; cycle++) {
          instances[0].enable();
          instances[1].enable();
          const wrappers = methods();
          for (const instance of instances) {
            instance.enable();
            instance.definitions[0].files[0].patch(copy);
          }
          expect(methods()).toEqual(wrappers);
          check(1);
          instances[firstDisabled].disable();
          instances[firstDisabled].disable();
          expect(methods()).toEqual(wrappers);
          check(1 - firstDisabled);
          instances[firstDisabled].enable();
          expect(methods()).toEqual(wrappers);
          check(firstDisabled);
          instances[1 - firstDisabled].disable();
          expect(methods()).toEqual(wrappers);
          check(firstDisabled);
          instances[firstDisabled].disable();
          expect(methods()).toEqual(originals);
          check();
          expect(
            wrappers[0].call(new copy.RunnableSequence(), 'saved wrapper')
          ).toBe('saved wrapper');
          expect(getTestSpans()).toHaveLength(0);
        }
      } finally {
        for (const instance of instances) instance.disable();
      }
    });
  }

  for (const installed of ['before', 'after']) {
    it(`preserves another wrapper installed ${installed} the workflow patch`, () => {
      const instance = new TestInstrumentation({ enabled: false });
      const copy = runnableModule();
      const target = copy.RunnableSequence.prototype;
      const original = target.invoke;
      const calls = sinon.spy();
      const unwrap = sinon.spy();
      const wrap = () => {
        const previous = target.invoke;
        const wrapper = Object.assign(
          function (this: typeof target, value: unknown) {
            calls();
            return previous.call(this, value);
          },
          {
            __original: previous,
            __wrapped: true,
            __unwrap: () => {
              unwrap();
              target.invoke = previous;
            },
          }
        );
        target.invoke = wrapper;
        return wrapper;
      };
      let otherWrapper = installed === 'before' ? wrap() : undefined;
      try {
        instance.enable();
        const file = instance.definitions[0].files[0];
        file.moduleExports = copy;
        file.patch(copy);
        if (installed === 'after') otherWrapper = wrap();
        for (let cycle = 0; cycle < 2; cycle++) {
          instance.enable();
          resetMemoryExporter();
          expect(new copy.RunnableSequence().invoke('enabled')).toBe('enabled');
          expect(getTestSpans()).toHaveLength(1);
          instance.disable();
          expect(target.invoke).toBe(otherWrapper);
          expect(new copy.RunnableSequence().invoke('disabled')).toBe(
            'disabled'
          );
          expect(getTestSpans()).toHaveLength(1);
        }
        expect(calls.callCount).toBe(4);
        expect(unwrap.called).toBe(false);
      } finally {
        instance.disable();
        target.invoke = original;
      }
    });
  }

  for (const method of ['invoke', 'batch'] as const) {
    for (const reenable of [false, true]) {
      it(`restores ${method} after outer wrappers are removed (re-enable=${reenable})`, () => {
        const first = new TestInstrumentation({ enabled: false });
        const second = new TestInstrumentation({ enabled: false });
        const copy = runnableModule();
        const target = copy.RunnableSequence.prototype;
        const original = target[method];
        const descriptor = Object.getOwnPropertyDescriptor(target, method);
        const receiver = new copy.RunnableSequence();
        const result = ['input'];
        const wrap = () => {
          const previous = target[method];
          const wrapper = function (this: typeof target, value: unknown) {
            expect(this).toBe(receiver);
            expect(value).toBe(result);
            return previous.call(this, value);
          };
          target[method] = wrapper;
          return {
            wrapper,
            unwrap: () => {
              target[method] = previous;
            },
          };
        };
        try {
          for (const instance of [first, second]) {
            instance.enable();
            const file = instance.definitions[0].files[0];
            file.moduleExports = copy;
            file.patch(copy);
          }
          const workflowWrapper = target[method];
          const inner = wrap();
          const outer = wrap();
          first.disable();
          resetMemoryExporter();
          expect(receiver[method](result)).toBe(result);
          expect(getTestSpans()).toHaveLength(1);
          second.disable();
          resetMemoryExporter();
          expect(receiver[method](result)).toBe(result);
          expect(target[method]).toBe(outer.wrapper);
          expect(getTestSpans()).toHaveLength(0);
          outer.unwrap();
          expect(receiver[method](result)).toBe(result);
          expect(target[method]).toBe(inner.wrapper);
          expect(getTestSpans()).toHaveLength(0);
          if (reenable) first.enable();
          inner.unwrap();
          expect(target[method]).toBe(workflowWrapper);
          expect(receiver[method](result)).toBe(result);
          expect(getTestSpans()).toHaveLength(reenable ? 1 : 0);
          if (reenable) {
            expect(target[method]).toBe(workflowWrapper);
            first.disable();
          }
          expect(target[method]).toBe(original);
          expect(Object.getOwnPropertyDescriptor(target, method)).toEqual(
            descriptor
          );

          // Cleanup must remove the registry entry as well as the wrapper.
          first.enable();
          const replacement = target[method];
          expect(replacement).not.toBe(original);
          expect(replacement).not.toBe(workflowWrapper);
          resetMemoryExporter();
          expect(workflowWrapper.call(receiver, result)).toBe(result);
          expect(getTestSpans()).toHaveLength(0);
          expect(target[method]).toBe(replacement);
          expect(receiver[method](result)).toBe(result);
          expect(getTestSpans()).toHaveLength(1);
          first.disable();
          expect(target[method]).toBe(original);
        } finally {
          first.disable();
          second.disable();
          target[method] = original;
        }
      });
    }
  }

  it('passes agent calls through while disabled and restores exposed wrappers', () => {
    const original = (_input: unknown, options: object) => options;
    const agent = { invoke: original };
    const pregel = {
      invoke: original,
      getState: original,
      _streamIterator() {},
      withConfig() {},
    };
    const receiver = { graph: pregel };
    markAgentGraph(receiver);

    function check<K extends string>(
      fileName: string,
      module: object,
      target: Record<K, typeof original>,
      method: K
    ) {
      const instance = new TestInstrumentation({ enabled: false });
      const file = instance.definitions
        .flatMap(definition => definition.files)
        .find(file => file.name === normalize(fileName))!;
      try {
        instance.enable();
        file.moduleExports = module;
        file.patch(module);
        const wrapped: typeof original = target[method];
        expect(wrapped).not.toBe(original);
        const outer = sinon.spy(wrapped);
        target[method] = outer;
        instance.disable();

        const options = {};
        expect(target[method].call(receiver, 'input', options)).toBe(options);
        expect(target[method]).toBe(outer);
        target[method] = wrapped;
        expect(target[method].call(receiver, 'input', options)).toBe(options);
        expect(target[method]).toBe(original);
      } finally {
        instance.disable();
      }
    }

    check(
      'langchain/dist/agents/ReactAgent.cjs',
      { ReactAgent: { prototype: agent } },
      agent,
      'invoke'
    );
    for (const method of ['invoke', 'getState'] as const) {
      check(
        '@langchain/langgraph/dist/pregel/index.cjs',
        { Pregel: { prototype: pregel } },
        pregel,
        method
      );
    }
  });

  const trackingHooks = [
    ['config', 'mergeConfigs'],
    ['base', 'pipe'],
    ['base', 'asTool'],
    ['base', 'assign'],
    ['base', 'withConfig'],
    ['base', 'invoke'],
    ['base', 'batch'],
    ['history', 'invoke'],
    ['history', 'batch'],
    ['passthrough', 'assign'],
    ['chat_models', 'withStructuredOutput'],
    ['structured_output', 'assembleStructuredOutputPipeline'],
    ['withAgentName', 'withAgentName'],
    ['utils', 'getPromptRunnable'],
  ] as const;

  for (const extension of ['cjs', 'js']) {
    for (const [fileName, method] of trackingHooks) {
      it(`preserves existing wrappers in the ${fileName}.${extension} ${method} tracking hook`, () => {
        const instances = [
          new TestInstrumentation({ enabled: false }),
          new TestInstrumentation({ enabled: false }),
        ];
        const failure = new Error('SDK failure');
        const original = sinon.spy(function (
          this: unknown,
          ...args: unknown[]
        ) {
          if (args[0] === failure) throw failure;
          return args[0];
        });
        const methods = {
          mergeConfigs: original,
          pipe: original,
          asTool: original,
          assign: original,
          withConfig: original,
          invoke: original,
          batch: original,
          withStructuredOutput: original,
          assembleStructuredOutputPipeline: original,
          withAgentName: original,
          getPromptRunnable: original,
        };
        class Owner {}
        const prototype = Object.assign(Owner.prototype, methods);
        const module = {
          ...runnableModule(),
          ...methods,
          Runnable: { prototype },
          RunnableBinding: { prototype },
          RunnableToolLike: Owner,
          RunnableWithMessageHistory: Owner,
          RunnablePassthrough: prototype,
          BaseChatModel: { prototype },
        };
        const target =
          fileName === 'config' ||
          fileName === 'structured_output' ||
          fileName === 'withAgentName' ||
          fileName === 'utils'
            ? module
            : prototype;
        const receiver = new Owner();
        const other = sinon.spy(function (this: unknown, ...args: unknown[]) {
          return Reflect.apply(original, this, args);
        });
        const unwrap = sinon.spy(() => {
          target[method] = original;
        });
        Object.assign(other, {
          __original: original,
          __wrapped: true,
          __unwrap: unwrap,
        });
        target[method] = other;
        const check = () => {
          const result = Promise.resolve('same promise');
          const args = [result, undefined, {}];
          expect(Reflect.apply(target[method], receiver, args)).toBe(result);
          expect(other.lastCall.thisValue).toBe(receiver);
          expect(other.lastCall.args).toEqual(args);
          expect(original.lastCall.thisValue).toBe(receiver);
          expect(original.lastCall.args).toEqual(args);
          expect(() =>
            Reflect.apply(target[method], receiver, [failure])
          ).toThrow(failure);
          expect(other.lastCall.exception).toBe(failure);
          expect(original.lastCall.exception).toBe(failure);
        };
        try {
          resetMemoryExporter();
          for (const instance of instances) {
            const file = instance.definitions
              .flatMap(definition => definition.files)
              .find(file => file.name.endsWith(`${fileName}.${extension}`))!;
            file.moduleExports = module;
          }
          const tracking = target[method];
          expect(unwrap.called).toBe(false);
          expect(tracking).not.toBe(other);
          expect(isWrapped(tracking)).toBe(false);
          expect(isWrapped(other)).toBe(true);
          check();
          for (let cycle = 0; cycle < 2; cycle++) {
            for (const instance of instances) instance.enable();
            expect(target[method]).toBe(tracking);
            check();
            for (const instance of instances) instance.disable();
            expect(target[method]).toBe(tracking);
            check();
          }
          expect(unwrap.called).toBe(false);
          expect(other.callCount).toBe(10);
          expect(original.callCount).toBe(10);
          expect(getTestSpans()).toHaveLength(0);

          const outer = Object.assign(
            sinon.spy(function (this: unknown, ...args: unknown[]) {
              return Reflect.apply(tracking, this, args);
            }),
            {
              __original: tracking,
              __wrapped: true,
              __unwrap: () => {
                target[method] = tracking;
              },
            }
          );
          instances[0].enable();
          target[method] = outer;
          instances[0].disable();
          expect(target[method]).toBe(outer);
          check();
          expect(outer.callCount).toBe(2);
          outer.__unwrap();
          check();
          expect(target[method]).toBe(tracking);
          expect(other.callCount).toBe(14);
          expect(original.callCount).toBe(14);
          expect(unwrap.called).toBe(false);
          expect(getTestSpans()).toHaveLength(0);
        } finally {
          for (const instance of instances) instance.disable();
        }
      });
    }
  }

  describe('constructor', () => {
    it('should create an instance', () => {
      expect(instrumentation).toBeInstanceOf(LangChainInstrumentation);
    });

    it('should have correct instrumentationName', () => {
      expect(instrumentation.instrumentationName).toBe(
        '@opentelemetry/instrumentation-langchain'
      );
    });
  });

  describe('setConfig', () => {
    function invokeWorkflow(instance: TestInstrumentation): boolean {
      const copy = runnableModule();
      const base = instance.definitions[0].files[0];
      const wasEnabled = instance.isEnabled();
      if (!wasEnabled) instance.enable();
      base.patch(copy, '1.0.0');
      try {
        resetMemoryExporter();
        new copy.RunnableSequence().invoke('private-input');
        const [span] = getTestSpans();
        return span.attributes['gen_ai.input.messages'] !== undefined;
      } finally {
        base.unpatch?.(copy, '1.0.0');
        if (!wasEnabled) instance.disable();
      }
    }

    it('defaults to no_content, accepts both canonical modes and resets to no_content', () => {
      const instance = new TestInstrumentation({ enabled: false });
      expect(invokeWorkflow(instance)).toBe(false);
      instance.setConfig({ enabled: false, captureContent: 'span_only' });
      expect(invokeWorkflow(instance)).toBe(true);
      instance.setConfig({ enabled: false, captureContent: 'no_content' });
      expect(invokeWorkflow(instance)).toBe(false);
      instance.setConfig({ enabled: false, captureContent: 'span_only' });
      expect(invokeWorkflow(instance)).toBe(true);
      instance.setConfig({ enabled: false });
      expect(invokeWorkflow(instance)).toBe(false);
    });

    it('rejects boolean TypeScript configuration and safely handles invalid JavaScript values', () => {
      const booleanConfig: LangChainInstrumentationConfig = {
        enabled: false,
        // @ts-expect-error Boolean content capture is no longer part of the API.
        captureContent: true,
      };
      const warn = sinon.spy();
      diag.setLogger(
        {
          error() {},
          warn,
          info() {},
          debug() {},
          verbose() {},
        },
        DiagLogLevel.WARN
      );
      const invalidValues = [
        booleanConfig.captureContent,
        false,
        'true',
        'false',
        'span',
        'none',
        1,
        {
          toString() {
            throw new Error('private value');
          },
        },
      ];
      for (const value of invalidValues) {
        const instance: TestInstrumentation = Reflect.construct(
          TestInstrumentation,
          [{ enabled: false, captureContent: value }]
        );
        expect(invokeWorkflow(instance)).toBe(false);
        instance.setConfig({
          enabled: false,
          captureContent: 'span_only',
        });
        expect(invokeWorkflow(instance)).toBe(true);
        Reflect.apply(instance.setConfig, instance, [
          { enabled: false, captureContent: value },
        ]);
        expect(invokeWorkflow(instance)).toBe(false);
      }
      expect(warn.callCount).toBe(invalidValues.length * 2);
      for (const args of warn.args)
        expect(args.at(-1)).toBe(
          'Invalid GenAI content capture mode; defaulting to no_content'
        );
    });

    describe('content capture environment', () => {
      for (const [value, expected] of [
        ['span_only', true],
        [' SPAN_ONLY ', true],
        ['Span_Only', true],
        ['no_content', false],
        [' NO_CONTENT ', false],
        ['No_Content', false],
      ] as const) {
        it(`honors ${value} dynamically when captureContent is omitted and lets explicit config override it`, () => {
          process.env[key] = value;
          const opposite = expected ? 'no_content' : 'span_only';

          // Omitting captureContent inherits the env var dynamically.
          const instance = new TestInstrumentation({ enabled: false });
          expect(invokeWorkflow(instance)).toBe(expected);

          // Explicit setConfig overrides the env var for this instrumentation.
          instance.setConfig({
            enabled: false,
            captureContent: opposite,
          });
          expect(invokeWorkflow(instance)).toBe(!expected);

          // Omitting captureContent in setConfig clears the override and inherits env again.
          instance.setConfig({ enabled: false });
          expect(invokeWorkflow(instance)).toBe(expected);

          // Deleting the env var falls back to default no_content dynamically.
          delete process.env[key];
          expect(invokeWorkflow(instance)).toBe(false);
        });
      }

      it('lets explicit constructor captureContent override the environment variable', () => {
        process.env[key] = 'SPAN_ONLY';
        const optedOut = new TestInstrumentation({
          enabled: false,
          captureContent: 'no_content',
        });
        expect(invokeWorkflow(optedOut)).toBe(false);

        process.env[key] = 'NO_CONTENT';
        const optedIn = new TestInstrumentation({
          enabled: false,
          captureContent: 'span_only',
        });
        expect(invokeWorkflow(optedIn)).toBe(true);
      });

      for (const value of [undefined, '', ' \t ']) {
        it(`defaults to no_content when environment is unset or blank (${JSON.stringify(value)}) and preserves explicit config`, () => {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
          const defaultInstance = new TestInstrumentation({ enabled: false });
          expect(invokeWorkflow(defaultInstance)).toBe(false);

          const explicitInstance = new TestInstrumentation({
            enabled: false,
            captureContent: 'span_only',
          });
          expect(invokeWorkflow(explicitInstance)).toBe(true);
        });
      }

      for (const value of [
        'true',
        'false',
        ' TRUE ',
        'span',
        'none',
        'private-invalid',
      ]) {
        it(`fails closed for invalid environment ${value} when config is omitted`, () => {
          const warn = sinon.spy();
          diag.setLogger(
            {
              error() {},
              warn,
              info() {},
              debug() {},
              verbose() {},
            },
            DiagLogLevel.WARN
          );
          process.env[key] = value;
          const instance = new TestInstrumentation({ enabled: false });
          expect(invokeWorkflow(instance)).toBe(false);
          expect(warn.callCount).toBe(1);
          expect(warn.firstCall.args).toEqual([
            '@opentelemetry/instrumentation-langchain',
            'Invalid GenAI content capture mode; defaulting to no_content',
          ]);

          // Explicit config still overrides the invalid env var.
          instance.setConfig({
            enabled: false,
            captureContent: 'span_only',
          });
          expect(invokeWorkflow(instance)).toBe(true);
        });
      }

      it('fails closed when explicit config is invalid even if environment is SPAN_ONLY', () => {
        const warn = sinon.spy();
        diag.setLogger(
          {
            error() {},
            warn,
            info() {},
            debug() {},
            verbose() {},
          },
          DiagLogLevel.WARN
        );
        process.env[key] = 'SPAN_ONLY';
        const instance: TestInstrumentation = Reflect.construct(
          TestInstrumentation,
          [{ enabled: false, captureContent: 'invalid-mode' }]
        );
        expect(invokeWorkflow(instance)).toBe(false);
        expect(warn.callCount).toBe(1);
        expect(warn.firstCall.args).toEqual([
          '@opentelemetry/instrumentation-langchain',
          'Invalid GenAI content capture mode; defaulting to no_content',
        ]);
      });
    });
  });
});

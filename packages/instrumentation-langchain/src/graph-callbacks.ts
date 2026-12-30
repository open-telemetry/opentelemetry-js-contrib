/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Context, DiagLogger } from '@opentelemetry/api';
import {
  GEN_AI_FINISH_REASON_VALUE_LENGTH,
  GEN_AI_FINISH_REASON_VALUE_STOP,
  GEN_AI_FINISH_REASON_VALUE_TOOL_CALL,
  type FinishReason,
  type TokenUsageDetails,
} from '@opentelemetry/genai-util';
import type { CallbackManager } from '@langchain/core/callbacks/manager';
import type { CallbackHandlerMethods } from '@langchain/core/callbacks/base';
import { isRecord } from './content';
import { ownValue } from './internal-workflows';
import { getToolContext, modelCallObservers } from './tool-callbacks';

interface GraphInvocation {
  context?: Context;
}

/** What an agent's own model calls reported during one invocation. */
export interface AgentModelCalls {
  usage: Pick<TokenUsageDetails, 'inputTokenCount' | 'outputTokenCount'>;
  /** Finish reasons by response ID. */
  finishReasons: Map<unknown, FinishReason | undefined>;
  /** The agent's newest model step, and the responses it got in it. */
  step: number;
  responses: { message: unknown; finishReason?: FinishReason }[];
}

const graphInvocations = new WeakMap<object, GraphInvocation>();

export function getGraphContext(callbacks: unknown): Context | undefined {
  const handlers = Array.isArray(callbacks)
    ? callbacks
    : ownValue(callbacks, 'handlers');
  let parent: Context | undefined;
  for (const handler of Array.isArray(handlers) ? handlers : []) {
    if (isRecord(handler))
      parent = graphInvocations.get(handler)?.context ?? parent;
  }
  return parent;
}

export function isManager(value: unknown): value is CallbackManager {
  return (
    isRecord(value) &&
    typeof value.copy === 'function' &&
    Array.isArray(value.handlers)
  );
}

/**
 * Keeps an agent from counting the model calls of a graph its middleware runs,
 * even if that graph gets no span.
 */
export function excludeFromParentAgent(config: Record<string, unknown>): void {
  const callbacks = ownValue(config, 'callbacks');
  const isObserver = (handler: object) => modelCallObservers.has(handler);
  if (Array.isArray(callbacks) && callbacks.some(isObserver)) {
    config.callbacks = callbacks.filter(handler => !isObserver(handler));
  } else if (isManager(callbacks) && callbacks.handlers.some(isObserver)) {
    // The middleware's own model calls still use the original manager.
    const copy = callbacks.copy();
    for (const handler of callbacks.handlers) {
      if (isObserver(handler)) copy.removeHandler(handler);
    }
    config.callbacks = copy;
  }
}

/**
 * Reads a chat model's finish reason. Newer provider packages add LangChain's
 * normalized value, older ones keep only the provider's own key and spelling.
 */
function parseFinishReason(message: unknown): FinishReason | undefined {
  const metadata = ownValue(message, 'response_metadata');
  const reason = [
    'normalized_finish_reason',
    'finish_reason',
    'stop_reason',
    'stopReason',
    'finishReason',
    'done_reason',
  ]
    .map(key => ownValue(metadata, key))
    .find(
      (value): value is string =>
        typeof value === 'string' && value !== '' && value !== 'other'
    );
  switch (reason?.toLowerCase()) {
    case 'stop':
    case 'end_turn':
    case 'stop_sequence':
      return GEN_AI_FINISH_REASON_VALUE_STOP;
    case 'length':
    case 'max_tokens':
      return GEN_AI_FINISH_REASON_VALUE_LENGTH;
    case 'tool_call':
    case 'tool_calls':
    case 'tool_use':
    case 'function_call':
      return GEN_AI_FINISH_REASON_VALUE_TOOL_CALL;
    default:
      return reason;
  }
}

function modelStep(metadata: unknown): unknown {
  return ownValue(metadata, 'langgraph_node') === 'model_request'
    ? ownValue(metadata, 'langgraph_step')
    : undefined;
}

function advanceModelStep(calls: AgentModelCalls, step: unknown): void {
  if (typeof step === 'number' && step > calls.step) {
    calls.step = step;
    calls.responses = [];
  }
}

function recordModelCall(
  calls: AgentModelCalls,
  response: unknown,
  step: unknown
): void {
  const usage = ownValue(response, 'usage_metadata');
  const input = ownValue(usage, 'input_tokens');
  const output = ownValue(usage, 'output_tokens');
  if (typeof input === 'number')
    calls.usage.inputTokenCount = (calls.usage.inputTokenCount ?? 0) + input;
  if (typeof output === 'number')
    calls.usage.outputTokenCount = (calls.usage.outputTokenCount ?? 0) + output;
  const finishReason = parseFinishReason(response);
  calls.finishReasons.set(ownValue(response, 'id'), finishReason);
  if (typeof step !== 'number' || step < calls.step) return;
  advanceModelStep(calls, step);
  calls.responses.push({ message: response, finishReason });
}

/**
 * Finds the finish reason of the model call that produced the agent's answer.
 * Middleware may call a model later, and may rewrite or remove the answer.
 */
export function getFinishReason(
  { finishReasons, responses }: AgentModelCalls,
  output: unknown
): FinishReason | undefined {
  const history = ownValue(output, 'messages');
  const ids = Array.isArray(history)
    ? history.map(message => ownValue(message, 'id'))
    : [];
  const last = ids.at(-1);
  if (last !== undefined && finishReasons.has(last))
    return finishReasons.get(last);
  // The final message is not a response, so use the agent's last model step.
  // Middleware can call models in that step too. The agent names the response
  // it uses, structured ones only keep their ID.
  const newest = [...responses].reverse();
  const answer = newest.find(
    ({ message }) =>
      ownValue(message, 'name') || ids.includes(ownValue(message, 'id'))
  );
  return (answer ?? newest[0])?.finishReason;
}

/**
 * Completion callbacks belong only to this graph invocation. Its inert parent
 * marker is inherited by nodes and subgraphs, independently of SDK run IDs.
 */
export function addGraphCallbacks(
  configured: CallbackManager,
  manager: typeof CallbackManager,
  start: (
    input: unknown,
    metadata: Record<string, unknown> | undefined,
    parent: Context | undefined
  ) => Context | undefined,
  end: (output: unknown, failure?: { error: unknown }) => void,
  diag: DiagLogger,
  generatedMessages?: WeakSet<object>,
  modelCalls?: AgentModelCalls
): CallbackManager {
  const parent = getGraphContext(configured);
  for (const handler of configured.handlers) {
    if (graphInvocations.has(handler)) configured.removeHandler(handler);
  }
  const invocation: GraphInvocation = {};
  let ended = false;
  const finish = (output: unknown, failure?: { error: unknown }) => {
    if (ended) return;
    ended = true;
    invocation.context = undefined;
    try {
      // LangGraph uses bubble-up errors for interrupts and parent commands.
      if (
        failure &&
        isRecord(failure.error) &&
        failure.error.is_bubble_up === true
      )
        failure = undefined;
    } catch {
      diag.warn('LangChain: could not classify graph failure');
    } finally {
      end(output, failure);
    }
  };
  const callbacks: CallbackHandlerMethods = {
    handleChainStart(
      _serialized,
      inputs,
      _runId,
      parentRunId,
      _tags,
      metadata
    ) {
      const toolParent = parentRunId
        ? getToolContext({ runId: parentRunId, handlers: configured.handlers })
        : undefined;
      invocation.context = start(inputs, metadata, toolParent ?? parent);
    },
    handleChainEnd(output) {
      finish(output);
    },
    handleChainError(error) {
      finish(undefined, { error });
    },
  };
  const handler = manager.fromHandlers(callbacks).handlers[0];
  handler.name = 'opentelemetry_langchain_graph';
  handler.awaitHandlers = true;
  configured.addHandler(handler, false);
  // A final state may contain only old conversation history. Only accept an
  // assistant response actually observed in this run's SDK model callbacks.
  const marker = manager.fromHandlers(
    generatedMessages
      ? {
          handleLLMEnd(result) {
            for (const generations of result.generations) {
              for (const generation of generations) {
                if ('message' in generation && isRecord(generation.message))
                  generatedMessages.add(generation.message);
              }
            }
          },
        }
      : {}
  ).handlers[0];
  if (generatedMessages) marker.awaitHandlers = true;
  marker.name = 'opentelemetry_langchain_graph_parent';
  graphInvocations.set(marker, invocation);
  configured.addHandler(marker, true);
  if (modelCalls) {
    const steps = new Map<string, unknown>();
    // getChild() makes the tool the parent. Implicit callbacks and forwarded
    // parentConfig keep the enclosing node as parent. Track both only during
    // the tool so wrapToolCall middleware can still make its own model calls.
    const toolRuns = new Map<string, string | undefined>();
    const insideTool = (parentRunId?: string) => {
      if (parentRunId === undefined) return false;
      if (toolRuns.has(parentRunId)) return true;
      for (const node of toolRuns.values()) {
        if (node === parentRunId) return true;
      }
      return false;
    };
    const endRun = (_result: unknown, runId: string) => {
      toolRuns.delete(runId);
    };
    const observer = manager.fromHandlers({
      handleToolStart(_tool, _input, runId, parentRunId) {
        toolRuns.set(runId, parentRunId);
      },
      handleToolEnd: endRun,
      handleToolError: endRun,
      handleChainStart(_chain, _input, runId, parentRunId, _tags, metadata) {
        // A runnable inside a tool becomes the parent of its own model calls.
        if (insideTool(parentRunId)) {
          toolRuns.set(runId, undefined);
          return;
        }
        // Middleware can recover from a failure or skip the model entirely.
        advanceModelStep(modelCalls, modelStep(metadata));
      },
      handleChainEnd: endRun,
      handleChainError: endRun,
      handleChatModelStart(
        _llm,
        _input,
        runId,
        parentRunId,
        _extra,
        _tags,
        metadata
      ) {
        if (!insideTool(parentRunId)) steps.set(runId, modelStep(metadata));
      },
      handleLLMEnd(result, runId) {
        const step = steps.get(runId);
        // A handler that is bound twice hears about the same call twice.
        if (!steps.delete(runId)) return;
        // Agents use the first candidate. The others repeat the call's usage.
        recordModelCall(
          modelCalls,
          ownValue(result.generations[0]?.[0], 'message'),
          step
        );
      },
      handleLLMError(_error, runId) {
        advanceModelStep(modelCalls, steps.get(runId));
        steps.delete(runId);
      },
    }).handlers[0];
    observer.name = 'opentelemetry_langchain_agent_model_calls';
    observer.awaitHandlers = true;
    // Nested graphs do not count towards this agent.
    modelCallObservers.add(observer);
    configured.addHandler(observer, true);
  }
  return configured;
}

/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ChatCompletionChunk } from 'openai/resources/chat/completions';
import type {
  ResponseOutputItem,
  ResponseStreamEvent,
} from 'openai/resources/responses/responses';

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0;
}

export function isChatOutputChunk(chunk: ChatCompletionChunk): boolean {
  return (chunk.choices ?? []).some(choice => {
    // Audio and reasoning deltas may be present on OpenAI-compatible servers,
    // even when they are not described by the SDK's Chat delta type.
    const delta = choice.delta as
      | (ChatCompletionChunk.Choice.Delta & {
          reasoning?: string;
          reasoning_content?: string;
          audio?: { data?: string; transcript?: string };
        })
      | undefined;
    return (
      !!delta &&
      (nonEmpty(delta.content) ||
        nonEmpty(delta.refusal) ||
        nonEmpty(delta.reasoning) ||
        nonEmpty(delta.reasoning_content) ||
        nonEmpty(delta.audio?.data) ||
        nonEmpty(delta.audio?.transcript) ||
        nonEmpty(delta.function_call?.name) ||
        nonEmpty(delta.function_call?.arguments) ||
        (delta.tool_calls ?? []).some(
          call =>
            nonEmpty(call.function?.name) || nonEmpty(call.function?.arguments)
        ))
    );
  });
}

/**
 * Responses streams may deliver output in deltas or in cumulative snapshots.
 * Track lengths per append-only output field, not the content itself, so repeated snapshots
 * are ignored while a payload first supplied in a done event still counts.
 */
export class ResponsesOutputTracker {
  private readonly _lengths = new Map<string, number>();

  private _record(key: string, value: unknown, delta = false): boolean {
    if (typeof value !== 'string' || value.length === 0) return false;
    const previous = this._lengths.get(key) ?? 0;
    const length = delta ? previous + value.length : value.length;
    if (length <= previous) return false;
    this._lengths.set(key, length);
    return true;
  }

  private _recordItem(index: number, item: ResponseOutputItem): boolean {
    let output = false;
    const record = (field: string, value: unknown) => {
      if (this._record(`${index}:${field}`, value)) output = true;
    };
    // Visit every field, even when more than one field carries output in the
    // same event. Only the event, not its individual fields, is timed.
    switch (item.type) {
      case 'message':
        (item.content ?? []).forEach((part, i) => {
          record(
            `${part.type}:${i}`,
            part.type === 'refusal' ? part.refusal : part.text
          );
        });
        break;
      case 'reasoning':
        record('encrypted_content', item.encrypted_content);
        (item.summary ?? []).forEach((part, i) =>
          record(`summary:${i}`, part.text)
        );
        item.content?.forEach((part, i) =>
          record(`reasoning_text:${i}`, part.text)
        );
        break;
      case 'compaction':
        record('encrypted_content', item.encrypted_content);
        break;
      case 'function_call':
      case 'mcp_call':
      case 'mcp_approval_request':
        record('name', item.name);
        record('arguments', item.arguments);
        break;
      case 'custom_tool_call':
        record('name', item.name);
        record('input', item.input);
        break;
      case 'code_interpreter_call':
      case 'program':
        record('code', item.code);
        break;
      case 'file_search_call':
        item.queries?.forEach((query, i) => record(`query:${i}`, query));
        break;
      case 'web_search_call':
        if (item.action?.type === 'search') {
          const queries = item.action.queries ?? [item.action.query];
          queries.forEach((query, i) => record(`query:${i}`, query));
        } else if (item.action?.type === 'open_page') {
          record('url', item.action.url);
        } else if (item.action?.type === 'find_in_page') {
          record('url', item.action.url);
          record('pattern', item.action.pattern);
        }
        break;
      case 'local_shell_call':
        item.action?.command?.forEach((command, i) =>
          record(`command:${i}`, command)
        );
        break;
      case 'shell_call':
        item.action?.commands?.forEach((command, i) =>
          record(`command:${i}`, command)
        );
        break;
      case 'apply_patch_call':
        record('path', item.operation?.path);
        if (item.operation && 'diff' in item.operation)
          record('diff', item.operation.diff);
        break;
      case 'computer_call':
        // Structured actions are output, but the surrounding status and IDs are not.
        (item.actions ?? (item.action ? [item.action] : [])).forEach(
          (action, i) => {
            if (action.type) record(`action:${i}`, JSON.stringify(action));
          }
        );
        break;
      case 'tool_search_call':
        if (item.arguments != null) {
          record(
            'arguments',
            typeof item.arguments === 'string'
              ? item.arguments
              : JSON.stringify(item.arguments)
          );
        }
        break;
      case 'image_generation_call':
        // The final image is a separate payload from progressive previews.
        record('image_result', item.result);
        break;
    }
    return output;
  }

  public onEvent(event: ResponseStreamEvent): boolean {
    const index = 'output_index' in event ? (event.output_index ?? 0) : 0;
    const content = 'content_index' in event ? (event.content_index ?? 0) : 0;
    const summary = 'summary_index' in event ? (event.summary_index ?? 0) : 0;
    const record = (field: string, value: unknown, delta = false) =>
      this._record(`${index}:${field}`, value, delta);

    switch (event.type) {
      case 'response.output_text.delta':
        return record(`output_text:${content}`, event.delta, true);
      case 'response.output_text.done':
        return record(`output_text:${content}`, event.text);
      case 'response.refusal.delta':
        return record(`refusal:${content}`, event.delta, true);
      case 'response.refusal.done':
        return record(`refusal:${content}`, event.refusal);
      case 'response.reasoning_text.delta':
        return record(`reasoning_text:${content}`, event.delta, true);
      case 'response.reasoning_text.done':
        return record(`reasoning_text:${content}`, event.text);
      case 'response.reasoning_summary_text.delta':
        return record(`summary:${summary}`, event.delta, true);
      case 'response.reasoning_summary_text.done':
        return record(`summary:${summary}`, event.text);
      case 'response.function_call_arguments.delta':
      case 'response.mcp_call_arguments.delta':
        return record('arguments', event.delta, true);
      case 'response.function_call_arguments.done': {
        const name = record('name', event.name);
        const args = record('arguments', event.arguments);
        return name || args;
      }
      case 'response.mcp_call_arguments.done':
        return record('arguments', event.arguments);
      case 'response.custom_tool_call_input.delta':
        return record('input', event.delta, true);
      case 'response.custom_tool_call_input.done':
        return record('input', event.input);
      case 'response.code_interpreter_call_code.delta':
        return record('code', event.delta, true);
      case 'response.code_interpreter_call_code.done':
        return record('code', event.code);
      case 'response.audio.delta':
      case 'response.audio.transcript.delta':
        return nonEmpty(event.delta);
      case 'response.image_generation_call.partial_image':
        return nonEmpty(event.partial_image_b64);
      case 'response.content_part.added':
      case 'response.content_part.done':
        return record(
          `${event.part.type}:${content}`,
          event.part.type === 'refusal' ? event.part.refusal : event.part.text
        );
      case 'response.reasoning_summary_part.added':
      case 'response.reasoning_summary_part.done':
        return record(`summary:${summary}`, event.part.text);
      case 'response.output_item.added':
      case 'response.output_item.done':
        return this._recordItem(index, event.item);
      case 'response.completed':
      case 'response.incomplete':
      case 'response.failed': {
        let output = false;
        event.response.output?.forEach((item, i) => {
          if (this._recordItem(i, item)) output = true;
        });
        return output;
      }
      default:
        return false;
    }
  }
}

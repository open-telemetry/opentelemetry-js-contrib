/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { expect } from 'expect';
import type { ResponseStreamEvent } from 'openai/resources/responses/responses';
import { ResponsesOutputTracker } from '../src/stream-output';

describe('Responses output event classification', () => {
  for (const type of [
    'response.output_text.delta',
    'response.refusal.delta',
    'response.reasoning_text.delta',
    'response.reasoning_summary_text.delta',
    'response.function_call_arguments.delta',
    'response.custom_tool_call_input.delta',
    'response.mcp_call_arguments.delta',
    'response.code_interpreter_call_code.delta',
    'response.audio.delta',
    'response.audio.transcript.delta',
  ]) {
    it(`counts only non-empty payloads in ${type}`, () => {
      for (const delta of ['x', ' ', '', undefined]) {
        expect(
          new ResponsesOutputTracker().onEvent({
            type,
            delta,
          } as ResponseStreamEvent)
        ).toBe(delta !== '' && delta !== undefined);
      }
    });
  }

  it('distinguishes payloads from item and part announcements', () => {
    const items = [
      [{ type: 'message', content: [] }, false],
      [
        { type: 'message', content: [{ type: 'output_text', text: 'x' }] },
        true,
      ],
      [{ type: 'reasoning', summary: [] }, false],
      [{ type: 'reasoning', summary: [{ text: 'x' }] }, true],
      [{ type: 'reasoning', summary: [], encrypted_content: 'x' }, true],
      [{ type: 'function_call', name: 'lookup', arguments: '' }, true],
      [{ type: 'function_call', name: '', arguments: '' }, false],
      [{ type: 'custom_tool_call', name: 'lookup', input: '' }, true],
      [{ type: 'mcp_call', name: 'lookup', arguments: '' }, true],
      [{ type: 'code_interpreter_call', code: '' }, false],
      [{ type: 'code_interpreter_call', code: 'x' }, true],
      [{ type: 'image_generation_call', result: null }, false],
      [{ type: 'image_generation_call', result: 'YQ==' }, true],
      [{ type: 'web_search_call', status: 'in_progress' }, false],
      [
        {
          type: 'web_search_call',
          action: { type: 'search', queries: ['query'] },
        },
        true,
      ],
      [
        {
          type: 'web_search_call',
          action: { type: 'open_page', url: 'https://example.test' },
        },
        true,
      ],
      [
        {
          type: 'web_search_call',
          action: {
            type: 'find_in_page',
            pattern: 'word',
            url: 'https://example.test',
          },
        },
        true,
      ],
      [{ type: 'file_search_call', queries: [] }, false],
      [{ type: 'file_search_call', queries: ['query'] }, true],
      [{ type: 'program', code: 'return 1' }, true],
      [{ type: 'compaction', encrypted_content: 'abc' }, true],
      [{ type: 'mcp_approval_request', name: 'lookup', arguments: '{}' }, true],
      [{ type: 'local_shell_call', action: { command: ['pwd'] } }, true],
      [{ type: 'shell_call', action: { commands: ['pwd'] } }, true],
      [
        {
          type: 'apply_patch_call',
          operation: { type: 'update_file', path: 'example.txt', diff: 'test' },
        },
        true,
      ],
      [
        { type: 'computer_call', actions: [{ type: 'click', x: 10, y: 10 }] },
        true,
      ],
      [{ type: 'tool_search_call', arguments: { query: 'lookup' } }, true],
    ] as const;
    for (const [item, expected] of items) {
      const tracker = new ResponsesOutputTracker();
      expect(
        tracker.onEvent({
          type: 'response.output_item.added',
          item,
        } as unknown as ResponseStreamEvent)
      ).toBe(expected);
      expect(
        tracker.onEvent({
          type: 'response.output_item.done',
          item,
        } as unknown as ResponseStreamEvent)
      ).toBe(false);
    }
    for (const part of [
      { type: 'output_text', text: '' },
      { type: 'refusal', refusal: 'No' },
      { type: 'reasoning_text', text: 'thinking' },
    ]) {
      expect(
        new ResponsesOutputTracker().onEvent({
          type: 'response.content_part.added',
          part,
        } as ResponseStreamEvent)
      ).toBe(part.type !== 'output_text');
    }
    expect(
      new ResponsesOutputTracker().onEvent({
        type: 'response.reasoning_summary_part.added',
        part: { text: 'x' },
      } as ResponseStreamEvent)
    ).toBe(true);
    for (const partial_image_b64 of ['', 'YQ==']) {
      expect(
        new ResponsesOutputTracker().onEvent({
          type: 'response.image_generation_call.partial_image',
          partial_image_b64,
        } as ResponseStreamEvent)
      ).toBe(partial_image_b64 !== '');
    }
  });

  it('counts new terminal payloads but not repeated snapshots', () => {
    const tracker = new ResponsesOutputTracker();
    const events = [
      [
        {
          type: 'response.output_text.delta',
          output_index: 0,
          content_index: 0,
          delta: 'Hel',
        },
        true,
      ],
      [
        {
          type: 'response.output_text.delta',
          output_index: 0,
          content_index: 0,
          delta: 'lo',
        },
        true,
      ],
      [
        {
          type: 'response.output_text.done',
          output_index: 0,
          content_index: 0,
          text: 'Hello',
        },
        false,
      ],
      [
        {
          type: 'response.content_part.done',
          output_index: 0,
          content_index: 0,
          part: { type: 'output_text', text: 'Hello!' },
        },
        true,
      ],
      [
        {
          type: 'response.output_item.done',
          output_index: 0,
          item: {
            type: 'message',
            content: [{ type: 'output_text', text: 'Hello!' }],
          },
        },
        false,
      ],
      [
        {
          type: 'response.output_item.done',
          output_index: 1,
          item: {
            type: 'message',
            content: [{ type: 'refusal', refusal: 'No' }],
          },
        },
        true,
      ],
      [
        {
          type: 'response.completed',
          response: {
            output: [
              {
                type: 'message',
                content: [{ type: 'output_text', text: 'Hello!' }],
              },
              {
                type: 'message',
                content: [{ type: 'refusal', refusal: 'No' }],
              },
              { type: 'image_generation_call', result: 'YQ==' },
            ],
          },
        },
        true,
      ],
      [
        {
          type: 'response.output_item.done',
          output_index: 2,
          item: { type: 'image_generation_call', result: 'YQ==' },
        },
        false,
      ],
    ] as const;
    for (const [event, expected] of events) {
      expect(tracker.onEvent(event as unknown as ResponseStreamEvent)).toBe(
        expected
      );
    }
  });

  for (const [deltaType, doneType, field] of [
    ['response.refusal.delta', 'response.refusal.done', 'refusal'],
    ['response.reasoning_text.delta', 'response.reasoning_text.done', 'text'],
    [
      'response.reasoning_summary_text.delta',
      'response.reasoning_summary_text.done',
      'text',
    ],
    [
      'response.function_call_arguments.delta',
      'response.function_call_arguments.done',
      'arguments',
    ],
    [
      'response.mcp_call_arguments.delta',
      'response.mcp_call_arguments.done',
      'arguments',
    ],
    [
      'response.custom_tool_call_input.delta',
      'response.custom_tool_call_input.done',
      'input',
    ],
    [
      'response.code_interpreter_call_code.delta',
      'response.code_interpreter_call_code.done',
      'code',
    ],
  ] as const) {
    it(`counts previously unseen content in ${doneType}`, () => {
      const tracker = new ResponsesOutputTracker();
      const event = { type: doneType, [field]: 'xy', output_index: 0 };
      expect(
        tracker.onEvent({
          type: deltaType,
          delta: 'x',
          output_index: 0,
        } as ResponseStreamEvent)
      ).toBe(true);
      expect(tracker.onEvent(event as unknown as ResponseStreamEvent)).toBe(
        true
      );
      expect(tracker.onEvent(event as unknown as ResponseStreamEvent)).toBe(
        false
      );
    });
  }

  it('counts a final image after previews and does not recount it in the final response', () => {
    const tracker = new ResponsesOutputTracker();
    const image = { type: 'image_generation_call', result: 'YQ==' };
    expect(
      tracker.onEvent({
        type: 'response.image_generation_call.partial_image',
        partial_image_b64: 'Yg==',
        output_index: 0,
      } as ResponseStreamEvent)
    ).toBe(true);
    expect(
      tracker.onEvent({
        type: 'response.output_item.done',
        item: image,
        output_index: 0,
      } as ResponseStreamEvent)
    ).toBe(true);
    expect(
      tracker.onEvent({
        type: 'response.completed',
        response: { output: [image] },
      } as ResponseStreamEvent)
    ).toBe(false);
  });
});

/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'node:assert/strict';
import { diag } from '@opentelemetry/api';
import { TelemetryHandler } from '../../src';
import { createTestTelemetryContext } from '../helpers/test-setup';

describe('RetrievalInvocation', () => {
  it('keeps tool and retrieval spans when the meter rejects retrieval duration', async () => {
    const ctx = createTestTelemetryContext();
    try {
      const meter = ctx.meterProvider.getMeter('test');
      const createHistogram = meter.createHistogram.bind(meter);
      const failure = new Error('retrieval duration unavailable');
      meter.createHistogram = (name, options) => {
        if (name === 'gen_ai.retrieval.duration') throw failure;
        return createHistogram(name, options);
      };
      const errors: unknown[] = [];
      const handler = new TelemetryHandler({
        instrumentationName: 'test',
        instrumentationVersion: '1.0.0',
        tracerProvider: ctx.tracerProvider,
        meterProvider: { getMeter: () => meter },
        diag: { ...diag, error: (_message, err) => errors.push(err) },
      });
      handler.startTool({ toolName: 'lookup' }).stop();
      assert.deepEqual(errors, []);
      handler.startRetrieval({}).stop();
      assert.deepEqual(errors, [failure]);
      assert.deepEqual(
        ctx.memoryExporter.getFinishedSpans().map(s => s.name),
        ['execute_tool lookup', 'retrieval']
      );
    } finally {
      await ctx.shutdown();
    }
  });

  it('records only document IDs and finite scores, without invoking document serialization', async () => {
    const ctx = createTestTelemetryContext();
    try {
      const handler = new TelemetryHandler({
        instrumentationName: 'test',
        instrumentationVersion: '1.0.0',
        tracerProvider: ctx.tracerProvider,
        config: { captureContent: 'span_only' },
      });
      const invocation = handler.startRetrieval({});
      const docs = [
        {
          id: 'a',
          score: 0,
          privateText: 'private',
          toJSON() {
            throw new Error('SDK document must not be serialized');
          },
        },
        { score: Infinity },
      ];
      class DocumentList extends Array<(typeof docs)[number]> {
        toJSON() {
          throw new Error('SDK document list must not be serialized');
        }
      }
      invocation.setDocuments(DocumentList.from(docs));
      invocation.stop();
      const [span] = ctx.memoryExporter.getFinishedSpans();
      assert.deepEqual(span.attributes, {
        'gen_ai.operation.name': 'retrieval',
        'gen_ai.retrieval.documents': '[{"id":"a","score":0},{}]',
      });
    } finally {
      await ctx.shutdown();
    }
  });
});

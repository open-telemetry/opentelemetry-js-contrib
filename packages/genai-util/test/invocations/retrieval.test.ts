/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'node:assert/strict';
import { diag } from '@opentelemetry/api';
import { TelemetryHandler } from '../../src';
import { createTestTelemetryContext } from '../helpers/test-setup';

describe('RetrievalInvocation', () => {
  it('reports a rejected retrieval histogram once and preserves spans and other metrics', async () => {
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
      assert.deepEqual(errors, [failure]);
      handler.startTool({ toolName: 'lookup' }).stop();
      handler.startRetrieval({}).stop();
      handler.startRetrieval({}).stop();
      assert.deepEqual(errors, [failure]);
      assert.deepEqual(
        ctx.memoryExporter.getFinishedSpans().map(s => s.name),
        ['execute_tool lookup', 'retrieval', 'retrieval']
      );
      const { resourceMetrics } = await ctx.metricReader.collect();
      assert.deepEqual(
        resourceMetrics.scopeMetrics.flatMap(scope =>
          scope.metrics.map(metric => metric.descriptor.name)
        ),
        ['gen_ai.execute_tool.duration']
      );
    } finally {
      await ctx.shutdown();
    }
  });

  it('omits documents on failure and skips nullish inputs on success', async () => {
    const ctx = createTestTelemetryContext();
    try {
      const handler = new TelemetryHandler({
        instrumentationName: 'test',
        instrumentationVersion: '1.0.0',
        tracerProvider: ctx.tracerProvider,
        config: { captureContent: 'span_only' },
      });
      const failed = handler.startRetrieval({});
      assert.equal(failed.setDocuments([{ id: 'private' }]), failed);
      failed.fail({ errorType: 'Error' });
      handler.startRetrieval({}).setDocuments(null).stop();
      handler.startRetrieval({}).setDocuments(undefined).stop();
      handler
        .startRetrieval({})
        .setDocuments([null, { id: 'a' }, undefined, { id: 'b' }])
        .stop();
      assert.deepEqual(
        ctx.memoryExporter
          .getFinishedSpans()
          .map(span => span.attributes['gen_ai.retrieval.documents']),
        [undefined, undefined, undefined, [{ id: 'a' }, { id: 'b' }]]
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
        'gen_ai.retrieval.documents': [{ id: 'a', score: 0 }, {}],
      });
    } finally {
      await ctx.shutdown();
    }
  });
});

/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { instrumentation } from './load-instrumentation';
import * as assert from 'node:assert/strict';
import {
  context,
  metrics,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';
import {
  getTestSpans,
  resetMemoryExporter,
  TestMetricReader,
} from '@opentelemetry/contrib-test-utils';
import { DataPointType, MeterProvider } from '@opentelemetry/sdk-metrics';
import { FakeEmbeddings, FakeVectorStore } from '@langchain/core/utils/testing';
import { RunnableLambda, RunnableSequence } from '@langchain/core/runnables';
import { BaseRetriever } from '@langchain/core/retrievers';
import * as sinon from 'sinon';

describe('LangChain vector store retrieval', () => {
  const document = {
    id: 'doc-1',
    pageContent: 'private text',
    metadata: { private: true },
  };
  let reader: TestMetricReader;
  let provider: MeterProvider;

  beforeEach(() => {
    reader = new TestMetricReader();
    provider = new MeterProvider({ readers: [reader] });
    instrumentation.setMeterProvider(provider);
    instrumentation.setConfig({});
    instrumentation.enable();
    resetMemoryExporter();
  });
  afterEach(async () => {
    instrumentation.disable();
    instrumentation.setMeterProvider(metrics.getMeterProvider());
    await provider.shutdown();
  });

  for (const searchType of ['similarity', 'mmr'] as const) {
    it(`nests one ${searchType} retrieval in the workflow without leaking documents`, async () => {
      const store = await FakeVectorStore.fromDocuments(
        [document],
        new FakeEmbeddings()
      );
      store.maxMarginalRelevanceSearch = async () => [document];
      const retriever = store.asRetriever({ k: 1, searchType });
      const workflow = RunnableSequence.from([
        RunnableLambda.from((input: string) => input),
        retriever,
      ]);
      const [result] = await workflow.invoke('private query');
      assert.equal(result.pageContent, document.pageContent);
      const spans = getTestSpans();
      assert.equal(spans.length, 2);
      const [retrieval, parent] = spans;
      assert.equal(retrieval.name, 'retrieval');
      assert.equal(retrieval.kind, SpanKind.INTERNAL);
      assert.equal(
        retrieval.parentSpanContext?.spanId,
        parent.spanContext().spanId
      );
      assert.equal(
        parent.attributes['gen_ai.operation.name'],
        'invoke_workflow'
      );
      assert.deepEqual(retrieval.attributes, {
        'gen_ai.operation.name': 'retrieval',
        'gen_ai.retrieval.top_k': 1,
      });
      const collection = await reader.collect();
      const histogram = collection.resourceMetrics.scopeMetrics
        .flatMap(s => s.metrics)
        .find(m => m.descriptor.name === 'gen_ai.retrieval.duration');
      assert.ok(histogram?.dataPointType === DataPointType.HISTOGRAM);
      assert.equal(histogram.descriptor.unit, 's');
      assert.equal(histogram.dataPoints[0].value.count, 1);
      assert.deepEqual(histogram.dataPoints[0].attributes, {
        'gen_ai.operation.name': 'retrieval',
      });
    });
  }

  it('captures only the query and returned IDs, including an empty result', async () => {
    instrumentation.setConfig({ captureContent: 'span_only' });
    const store = new FakeVectorStore(new FakeEmbeddings());
    store.similaritySearch = async () => [document];
    await store.asRetriever().invoke('private query');
    store.similaritySearch = async () => [];
    await store.asRetriever().invoke('no matches');
    const [found, empty] = getTestSpans();
    assert.equal(
      found.attributes['gen_ai.retrieval.query.text'],
      'private query'
    );
    assert.deepEqual(found.attributes['gen_ai.retrieval.documents'], [
      { id: 'doc-1' },
    ]);
    assert.deepEqual(empty.attributes['gen_ai.retrieval.documents'], []);
  });

  it('nests a provider client span under one retrieval span', async () => {
    const store = new FakeVectorStore(new FakeEmbeddings());
    store._vectorstoreType = () => 'provider';
    store.similaritySearch = async () => {
      trace
        .getTracer('provider')
        .startSpan('search', { kind: SpanKind.CLIENT })
        .end();
      return [document];
    };
    await store.asRetriever().invoke('query');
    const spans = getTestSpans();
    assert.equal(spans.length, 2);
    const [client, retrieval] = spans;
    assert.equal(client.kind, SpanKind.CLIENT);
    assert.equal(retrieval.name, 'retrieval');
    assert.equal(retrieval.kind, SpanKind.INTERNAL);
    assert.equal(
      client.parentSpanContext?.spanId,
      retrieval.spanContext().spanId
    );
  });

  it('respects a later BaseRetriever.invoke hook', async () => {
    const retriever = new FakeVectorStore(new FakeEmbeddings()).asRetriever();
    const options = { tags: ['lookup'] };
    const hook = sinon.spy(BaseRetriever.prototype, 'invoke');
    try {
      const result = retriever.invoke('query', options);
      assert.ok(hook.calledOn(retriever));
      assert.deepEqual(hook.lastCall.args, ['query', options]);
      assert.equal(result, hook.lastCall.returnValue);
      await result;
      assert.equal(hook.callCount, 1);
    } finally {
      hook.restore();
    }
    assert.deepEqual(
      getTestSpans().map(span => span.name),
      ['retrieval']
    );
  });

  it('preserves the original error without recording its message or a result', async () => {
    instrumentation.setConfig({ captureContent: 'span_only' });
    const failure = new RangeError('private failure');
    const embeddings = new FakeEmbeddings();
    embeddings.embedQuery = async () => {
      throw failure;
    };
    const retriever = new FakeVectorStore(embeddings).asRetriever();
    await assert.rejects(retriever.invoke('query'), error => error === failure);
    const [span] = getTestSpans();
    assert.deepEqual(span.status, { code: SpanStatusCode.ERROR });
    assert.equal(span.attributes['error.type'], 'RangeError');
    assert.equal(span.attributes['gen_ai.retrieval.documents'], undefined);
  });

  it('ignores direct searches, suppressed calls, and disabled instrumentation', async () => {
    const store = new FakeVectorStore(new FakeEmbeddings());
    await store.similaritySearch('direct');
    const retriever = store.asRetriever();
    await context.with(suppressTracing(context.active()), () =>
      retriever.invoke('suppressed')
    );
    instrumentation.disable();
    await retriever.invoke('disabled');
    assert.deepEqual(getTestSpans(), []);
    assert.deepEqual((await reader.collect()).resourceMetrics.scopeMetrics, []);
  });
});

/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

const assert = require('node:assert/strict');
const withTelemetry = require('./with-telemetry.cjs');

withTelemetry(async () => {
  const { MemoryVectorStore } =
    process.argv[2] === 'esm'
      ? await import('@langchain/classic/vectorstores/memory')
      : require('@langchain/classic/vectorstores/memory');
  const { FakeEmbeddings } = require('@langchain/core/utils/testing');
  const store = await MemoryVectorStore.fromDocuments(
    [{ id: 'doc-1', pageContent: 'example text', metadata: {} }],
    new FakeEmbeddings()
  );
  const retriever = store.asRetriever({ k: 1 });
  if (process.argv[2] === 'workflow') {
    const { context } = require('@opentelemetry/api');
    const {
      AsyncLocalStorageContextManager,
    } = require('@opentelemetry/context-async-hooks');
    const {
      RunnableLambda,
      RunnableSequence,
    } = require('@langchain/core/runnables');
    context.setGlobalContextManager(
      new AsyncLocalStorageContextManager().enable()
    );
    try {
      const workflow = RunnableSequence.from([
        RunnableLambda.from(query => query),
        retriever,
      ]);
      assert.equal(
        (await workflow.invoke('example query', { runName: 'lookup' }))[0].id,
        'doc-1'
      );
    } finally {
      context.disable();
    }
  } else if (process.argv[2] === 'error') {
    const failure = new TypeError('synthetic retrieval failure');
    store.embeddings.embedQuery = async () => {
      throw failure;
    };
    await assert.rejects(
      retriever.invoke('example query'),
      error => error === failure
    );
  } else {
    assert.equal((await retriever.invoke('example query'))[0].id, 'doc-1');
  }
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

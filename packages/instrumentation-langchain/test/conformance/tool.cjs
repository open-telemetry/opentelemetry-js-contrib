/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

const assert = require('node:assert/strict');
const withTelemetry = require('./with-telemetry.cjs');

async function main() {
  const { tool } = require('@langchain/core/tools');
  const failure = new TypeError('synthetic tool failure');
  const fail = process.argv[2] === 'error';
  const serializedResult = process.argv[2] === 'serialized-result';
  const result = serializedResult
    ? new Date('2026-01-01T00:00:00Z')
    : 'tool result';
  const operation = tool(
    async () => {
      if (fail) throw failure;
      return result;
    },
    { name: 'test_tool', description: 'Offline donated tool scenario' }
  );
  if (fail) {
    await assert.rejects(operation.invoke('hello'), error => error === failure);
  } else {
    assert.equal(await operation.invoke('hello'), result);
  }
}

withTelemetry(main).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

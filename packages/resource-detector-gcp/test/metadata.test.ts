/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as nock from 'nock';
import * as metadata from '../src/metadata';

describe('GCP metadata client', () => {
  beforeEach(() => {
    metadata.resetIsAvailableCache();
    nock.disableNetConnect();
  });

  afterEach(() => {
    delete process.env.GCE_METADATA_HOST;
    delete process.env.GCE_METADATA_IP;
    delete process.env.METADATA_SERVER_DETECTION;
    nock.cleanAll();
    nock.enableNetConnect();
    metadata.resetIsAvailableCache();
  });

  it('returns true for isAvailable when metadata server responds with Metadata-Flavor: Google', async () => {
    const scope = nock('http://169.254.169.254')
      .get('/computeMetadata/v1/instance')
      .matchHeader('Metadata-Flavor', 'Google')
      .reply(200, 'ok', { 'Metadata-Flavor': 'Google' });

    assert.strictEqual(await metadata.isAvailable(), true);
    assert.strictEqual(scope.isDone(), true);

    // Cached on second call
    assert.strictEqual(await metadata.isAvailable(), true);
  });

  it('returns false for isAvailable when Metadata-Flavor header is missing', async () => {
    nock('http://169.254.169.254')
      .get('/computeMetadata/v1/instance')
      .reply(200, 'ok');

    assert.strictEqual(await metadata.isAvailable(), false);
  });

  it('returns false for isAvailable on network error', async () => {
    nock('http://169.254.169.254')
      .get('/computeMetadata/v1/instance')
      .replyWithError('EHOSTUNREACH');

    assert.strictEqual(await metadata.isAvailable(), false);
  });

  it('fetches instance and project properties as raw strings preserving 64-bit IDs', async () => {
    process.env.GCE_METADATA_HOST = 'metadata.test.local:8080';
    nock('http://metadata.test.local:8080')
      .get('/computeMetadata/v1/instance/id')
      .matchHeader('Metadata-Flavor', 'Google')
      .reply(200, '4520031799277581759');
    nock('http://metadata.test.local:8080')
      .get('/computeMetadata/v1/project/project-id')
      .matchHeader('Metadata-Flavor', 'Google')
      .reply(200, 'my-gcp-project');

    assert.strictEqual(await metadata.instance('id'), '4520031799277581759');
    assert.strictEqual(await metadata.project('project-id'), 'my-gcp-project');
  });

  it('respects METADATA_SERVER_DETECTION assume-present and none', async () => {
    process.env.METADATA_SERVER_DETECTION = 'assume-present';
    assert.strictEqual(await metadata.isAvailable(), true);

    process.env.METADATA_SERVER_DETECTION = 'none';
    assert.strictEqual(await metadata.isAvailable(), false);
  });

  it('rejects on non-2xx metadata responses', async () => {
    nock('http://169.254.169.254')
      .get('/computeMetadata/v1/instance/missing')
      .reply(404, 'Not Found');

    await assert.rejects(
      () => metadata.instance('missing'),
      /Unsuccessful response status code/
    );
  });
});

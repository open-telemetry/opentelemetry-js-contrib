/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as nock from 'nock';
import * as metadata from '../src/metadata';

const DEFAULT_HOST = 'http://169.254.169.254';
const GOOGLE_HEADER = { 'Metadata-Flavor': 'Google' };

const ENV_VARS_TOUCHED = [
  'GCE_METADATA_HOST',
  'GCE_METADATA_IP',
  'METADATA_SERVER_DETECTION',
  'CLOUD_RUN_JOB',
  'FUNCTION_NAME',
  'K_SERVICE',
  'CLOUD_RUN_WORKER_POOL',
];

/** Starts a local server whose request handler is supplied by the test. */
async function startServer(
  handler: http.RequestListener
): Promise<{ host: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    host: `127.0.0.1:${port}`,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe('GCP metadata client', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const name of ENV_VARS_TOUCHED) {
      savedEnv[name] = process.env[name];
      delete process.env[name];
    }
    metadata.resetIsAvailableCache();
    nock.disableNetConnect();
    nock.enableNetConnect('127.0.0.1');
  });

  afterEach(() => {
    for (const name of ENV_VARS_TOUCHED) {
      if (savedEnv[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = savedEnv[name];
      }
    }
    nock.cleanAll();
    nock.enableNetConnect();
    metadata.resetIsAvailableCache();
  });

  describe('isAvailable', () => {
    it('returns true when the server responds with Metadata-Flavor: Google, and caches it', async () => {
      const scope = nock(DEFAULT_HOST)
        .get('/computeMetadata/v1/instance')
        .matchHeader('Metadata-Flavor', 'Google')
        .reply(200, 'ok', GOOGLE_HEADER);

      assert.strictEqual(await metadata.isAvailable(), true);
      assert.strictEqual(scope.isDone(), true);
      // A second request would fail: nock has no interceptor left.
      assert.strictEqual(await metadata.isAvailable(), true);
    });

    it('shares one probe between concurrent callers', async () => {
      const scope = nock(DEFAULT_HOST)
        .get('/computeMetadata/v1/instance')
        .once()
        .reply(200, 'ok', GOOGLE_HEADER);

      const results = await Promise.all([
        metadata.isAvailable(),
        metadata.isAvailable(),
        metadata.isAvailable(),
      ]);

      assert.deepStrictEqual(results, [true, true, true]);
      assert.strictEqual(scope.isDone(), true);
    });

    it('returns false when the Metadata-Flavor header is missing', async () => {
      nock(DEFAULT_HOST).get('/computeMetadata/v1/instance').reply(200, 'ok');

      assert.strictEqual(await metadata.isAvailable(), false);
    });

    it('returns false on 404', async () => {
      nock(DEFAULT_HOST)
        .get('/computeMetadata/v1/instance')
        .reply(404, 'Not Found', GOOGLE_HEADER);

      assert.strictEqual(await metadata.isAvailable(), false);
    });

    it('returns false on network error', async () => {
      nock(DEFAULT_HOST)
        .get('/computeMetadata/v1/instance')
        .replyWithError('EHOSTUNREACH');

      assert.strictEqual(await metadata.isAvailable(), false);
    });

    it('returns false within the off-GCP timeout when the server never answers', async () => {
      const server = await startServer(() => {
        /* never respond */
      });
      process.env.GCE_METADATA_HOST = server.host;
      try {
        const start = Date.now();
        assert.strictEqual(await metadata.isAvailable(), false);
        const elapsed = Date.now() - start;
        assert.ok(elapsed < 2500, `took ${elapsed}ms`);
      } finally {
        await server.close();
      }
    });
  });

  describe('METADATA_SERVER_DETECTION', () => {
    it('assume-present returns true without a request', async () => {
      process.env.METADATA_SERVER_DETECTION = 'assume-present';
      assert.strictEqual(await metadata.isAvailable(), true);
    });

    it('none returns false without a request', async () => {
      process.env.METADATA_SERVER_DETECTION = 'none';
      assert.strictEqual(await metadata.isAvailable(), false);
    });

    it('is case- and whitespace-insensitive', async () => {
      process.env.METADATA_SERVER_DETECTION = ' Assume-Present ';
      assert.strictEqual(await metadata.isAvailable(), true);
    });

    it('bios-only uses the local residency check without a request', async () => {
      process.env.METADATA_SERVER_DETECTION = 'bios-only';
      process.env.K_SERVICE = 'my-service';
      assert.strictEqual(await metadata.isAvailable(), true);
    });

    it('ping-only probes the server', async () => {
      process.env.METADATA_SERVER_DETECTION = 'ping-only';
      const scope = nock(DEFAULT_HOST)
        .get('/computeMetadata/v1/instance')
        .reply(200, 'ok', GOOGLE_HEADER);

      assert.strictEqual(await metadata.isAvailable(), true);
      assert.strictEqual(scope.isDone(), true);
    });

    it('rejects unknown values', async () => {
      process.env.METADATA_SERVER_DETECTION = 'sometimes';
      await assert.rejects(() => metadata.isAvailable(), RangeError);
    });
  });

  describe('instance and project', () => {
    it('return raw text, preserving 64-bit IDs', async () => {
      process.env.GCE_METADATA_HOST = 'metadata.test.local:8080';
      nock('http://metadata.test.local:8080')
        .get('/computeMetadata/v1/instance/id')
        .matchHeader('Metadata-Flavor', 'Google')
        .reply(200, '4520031799277581759', GOOGLE_HEADER)
        .get('/computeMetadata/v1/project/project-id')
        .matchHeader('Metadata-Flavor', 'Google')
        .reply(200, 'my-gcp-project', GOOGLE_HEADER);

      assert.strictEqual(await metadata.instance('id'), '4520031799277581759');
      assert.strictEqual(
        await metadata.project('project-id'),
        'my-gcp-project'
      );
    });

    it('prefer GCE_METADATA_IP over GCE_METADATA_HOST', async () => {
      process.env.GCE_METADATA_IP = '10.0.0.1:9000';
      process.env.GCE_METADATA_HOST = 'ignored.test.local';
      nock('http://10.0.0.1:9000')
        .get('/computeMetadata/v1/instance/name')
        .reply(200, 'vm-1', GOOGLE_HEADER);

      assert.strictEqual(await metadata.instance('name'), 'vm-1');
    });

    it('accept a host with an http:// scheme', async () => {
      process.env.GCE_METADATA_HOST = 'http://metadata.test.local';
      nock('http://metadata.test.local')
        .get('/computeMetadata/v1/instance/name')
        .reply(200, 'vm-1', GOOGLE_HEADER);

      assert.strictEqual(await metadata.instance('name'), 'vm-1');
    });

    it('reject on non-2xx responses', async () => {
      nock(DEFAULT_HOST)
        .get('/computeMetadata/v1/instance/missing')
        .reply(404, 'Not Found', GOOGLE_HEADER);

      await assert.rejects(
        () => metadata.instance('missing'),
        /Unsuccessful response status code fetching instance\/missing: 404/
      );
    });

    it('reject when the Metadata-Flavor header is missing', async () => {
      nock(DEFAULT_HOST)
        .get('/computeMetadata/v1/instance/name')
        .reply(200, 'not-really-gcp');

      await assert.rejects(
        () => metadata.instance('name'),
        /expected Metadata-Flavor 'Google', got no header/
      );
    });

    it('retry requests that got no response', async () => {
      nock(DEFAULT_HOST)
        .get('/computeMetadata/v1/instance/name')
        .replyWithError('ECONNRESET')
        .get('/computeMetadata/v1/instance/name')
        .reply(200, 'vm-1', GOOGLE_HEADER);

      assert.strictEqual(await metadata.instance('name'), 'vm-1');
    });

    it('do not retry requests that got an error response', async () => {
      const scope = nock(DEFAULT_HOST)
        .get('/computeMetadata/v1/instance/name')
        .once()
        .reply(500, 'oops', GOOGLE_HEADER);

      await assert.rejects(() => metadata.instance('name'), /500/);
      assert.strictEqual(scope.isDone(), true);
    });

    it('reject, rather than hang, when the connection drops mid-body', async () => {
      const server = await startServer((_req, res) => {
        res.writeHead(200, { ...GOOGLE_HEADER, 'Content-Length': '100' });
        res.write('partial');
        setTimeout(() => res.socket?.destroy(), 20);
      });
      process.env.GCE_METADATA_HOST = server.host;
      try {
        await assert.rejects(
          () => metadata.instance('name'),
          /aborted|closed before it was complete/
        );
      } finally {
        await server.close();
      }
    });
  });
});

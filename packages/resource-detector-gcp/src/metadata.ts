/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as http from 'http';

const DEFAULT_METADATA_HOST = '169.254.169.254';
const METADATA_BASE_PATH = '/computeMetadata/v1';
const METADATA_HEADER_NAME = 'Metadata-Flavor';
const METADATA_HEADER_VALUE = 'Google';
const METADATA_TIMEOUT_MS = 1000;

function getMetadataHost(): { hostname: string; port?: number } {
  const envHost =
    process.env.GCE_METADATA_HOST ||
    process.env.GCE_METADATA_IP ||
    DEFAULT_METADATA_HOST;
  const normalized = envHost.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const colonIdx = normalized.lastIndexOf(':');
  if (colonIdx !== -1) {
    const port = Number(normalized.slice(colonIdx + 1));
    if (!Number.isNaN(port)) {
      return { hostname: normalized.slice(0, colonIdx), port };
    }
  }
  return { hostname: normalized };
}

function requestMetadata(path: string): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> {
  const { hostname, port } = getMetadataHost();
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname,
        port,
        path,
        method: 'GET',
        timeout: METADATA_TIMEOUT_MS,
        headers: {
          [METADATA_HEADER_NAME]: METADATA_HEADER_VALUE,
        },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('GCP metadata request timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

let isAvailableCache: boolean | undefined;

export function resetIsAvailableCache(): void {
  isAvailableCache = undefined;
}

export async function isAvailable(): Promise<boolean> {
  const mode = process.env.METADATA_SERVER_DETECTION;
  if (mode === 'assume-present') {
    return true;
  }
  if (mode === 'none') {
    return false;
  }
  if (isAvailableCache !== undefined) {
    return isAvailableCache;
  }
  try {
    const res = await requestMetadata(`${METADATA_BASE_PATH}/instance`);
    isAvailableCache =
      res.statusCode >= 200 &&
      res.statusCode < 300 &&
      res.headers['metadata-flavor'] === METADATA_HEADER_VALUE;
    return isAvailableCache;
  } catch {
    isAvailableCache = false;
    return false;
  }
}

export async function instance<T = string>(property: string): Promise<T> {
  const res = await requestMetadata(
    `${METADATA_BASE_PATH}/instance/${property}`
  );
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(
      `Unsuccessful response status code fetching instance/${property}: ${res.statusCode}`
    );
  }
  return res.body as unknown as T;
}

export async function project<T = string>(property: string): Promise<T> {
  const res = await requestMetadata(
    `${METADATA_BASE_PATH}/project/${property}`
  );
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(
      `Unsuccessful response status code fetching project/${property}: ${res.statusCode}`
    );
  }
  return res.body as unknown as T;
}

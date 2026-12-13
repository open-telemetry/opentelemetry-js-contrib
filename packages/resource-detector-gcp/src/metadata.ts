/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Minimal client for the GCP metadata server, replacing `gcp-metadata`.
 *
 * Behaviour mirrors gcp-metadata where the detectors depend on it:
 * - Host comes from GCE_METADATA_IP, then GCE_METADATA_HOST, then 169.254.169.254.
 * - Every response must carry `Metadata-Flavor: Google`.
 * - METADATA_SERVER_DETECTION accepts assume-present, none, bios-only, ping-only.
 * - Requests that get no response are retried; on GCP the timeout is generous.
 *
 * Values are returned as raw response text, so 64-bit IDs keep full precision.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';

const DEFAULT_METADATA_HOST = '169.254.169.254';
const METADATA_BASE_PATH = '/computeMetadata/v1';
const METADATA_HEADER_NAME = 'Metadata-Flavor';
const METADATA_HEADER_VALUE = 'Google';

// Off GCP the metadata IP is often tarpitted, so give up quickly.
const OFF_GCP_TIMEOUT_MS = 1000;
// On GCP the server exists but can be slow during cold starts.
const ON_GCP_TIMEOUT_MS = 10000;
// Retries apply only to requests that got no response (network error, timeout).
const PROPERTY_REQUEST_RETRIES = 3;

const DETECTION_MODES = ['assume-present', 'none', 'bios-only', 'ping-only'];

const SERVERLESS_ENV_VARS = [
  'CLOUD_RUN_JOB',
  'FUNCTION_NAME',
  'K_SERVICE',
  'CLOUD_RUN_WORKER_POOL',
];
const GCE_LINUX_BIOS_DATE_PATH = '/sys/class/dmi/id/bios_date';
const GCE_LINUX_BIOS_VENDOR_PATH = '/sys/class/dmi/id/bios_vendor';
const GCE_MAC_ADDRESS_PREFIX = /^42:01/;

interface MetadataResponse {
  statusCode: number;
  metadataFlavor: string | undefined;
  body: string;
}

let isAvailableCache: Promise<boolean> | undefined;
let gcpResidencyCache: boolean | undefined;

/** Clears cached detection results. Used by tests. */
export function resetIsAvailableCache(): void {
  isAvailableCache = undefined;
  gcpResidencyCache = undefined;
}

export async function isAvailable(): Promise<boolean> {
  const mode = process.env.METADATA_SERVER_DETECTION?.trim().toLowerCase();
  if (mode) {
    if (!DETECTION_MODES.includes(mode)) {
      throw new RangeError(
        `Unknown METADATA_SERVER_DETECTION value '${mode}'. Expected one of: ${DETECTION_MODES.join(', ')}, or unset.`
      );
    }
    if (mode === 'assume-present') {
      return true;
    }
    if (mode === 'none') {
      return false;
    }
    if (mode === 'bios-only') {
      return isLikelyOnGcp();
    }
  }

  // Share one probe between concurrent callers.
  if (isAvailableCache === undefined) {
    isAvailableCache = probeMetadataServer();
  }
  return isAvailableCache;
}

export async function instance(property: string): Promise<string> {
  return fetchMetadataText(`instance/${property}`, PROPERTY_REQUEST_RETRIES);
}

export async function project(property: string): Promise<string> {
  return fetchMetadataText(`project/${property}`, PROPERTY_REQUEST_RETRIES);
}

async function probeMetadataServer(): Promise<boolean> {
  try {
    await fetchMetadataText('instance', 0);
    return true;
  } catch {
    return false;
  }
}

async function fetchMetadataText(
  metadataPath: string,
  retries: number
): Promise<string> {
  const url = metadataUrl(metadataPath);
  const res = await requestWithRetries(url, requestTimeoutMs(), retries);

  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(
      `Unsuccessful response status code fetching ${metadataPath}: ${res.statusCode}`
    );
  }
  if (res.metadataFlavor !== METADATA_HEADER_VALUE) {
    const got = res.metadataFlavor ? `'${res.metadataFlavor}'` : 'no header';
    throw new Error(
      `Invalid response from metadata server fetching ${metadataPath}: expected ${METADATA_HEADER_NAME} '${METADATA_HEADER_VALUE}', got ${got}`
    );
  }
  return res.body;
}

function metadataUrl(metadataPath: string): URL {
  const configuredHost =
    process.env.GCE_METADATA_IP ||
    process.env.GCE_METADATA_HOST ||
    DEFAULT_METADATA_HOST;
  const base = /^https?:\/\//.test(configuredHost)
    ? configuredHost
    : `http://${configuredHost}`;
  return new URL(`${METADATA_BASE_PATH}/${metadataPath}`, base);
}

function requestTimeoutMs(): number {
  return isLikelyOnGcp() ? ON_GCP_TIMEOUT_MS : OFF_GCP_TIMEOUT_MS;
}

async function requestWithRetries(
  url: URL,
  timeoutMs: number,
  retries: number
): Promise<MetadataResponse> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await requestOnce(url, timeoutMs);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

function requestOnce(url: URL, timeoutMs: number): Promise<MetadataResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: 'GET',
        timeout: timeoutMs,
        headers: { [METADATA_HEADER_NAME]: METADATA_HEADER_VALUE },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', reject);
        // 'close' fires both after a full body and when the connection drops
        // mid-body; `complete` tells the two apart.
        res.on('close', () => {
          if (!res.complete) {
            reject(
              new Error('GCP metadata response closed before it was complete')
            );
            return;
          }
          const flavor = res.headers[METADATA_HEADER_NAME.toLowerCase()];
          resolve({
            statusCode: res.statusCode ?? 0,
            metadataFlavor: Array.isArray(flavor) ? flavor[0] : flavor,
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

/**
 * Cheap local check for "probably running on GCP", used to pick timeouts and
 * for METADATA_SERVER_DETECTION=bios-only. Same signals as gcp-metadata.
 */
function isLikelyOnGcp(): boolean {
  if (gcpResidencyCache === undefined) {
    gcpResidencyCache =
      isGoogleCloudServerless() ||
      isGoogleComputeEngineLinux() ||
      hasGoogleComputeEngineMacAddress();
  }
  return gcpResidencyCache;
}

function isGoogleCloudServerless(): boolean {
  return SERVERLESS_ENV_VARS.some(key => Boolean(process.env[key]));
}

function isGoogleComputeEngineLinux(): boolean {
  if (os.platform() !== 'linux') {
    return false;
  }
  try {
    fs.statSync(GCE_LINUX_BIOS_DATE_PATH);
    const biosVendor = fs.readFileSync(GCE_LINUX_BIOS_VENDOR_PATH, 'utf8');
    return /Google/.test(biosVendor);
  } catch {
    return false;
  }
}

function hasGoogleComputeEngineMacAddress(): boolean {
  const interfaces = Object.values(os.networkInterfaces());
  for (const addresses of interfaces) {
    if (!addresses) {
      continue;
    }
    if (addresses.some(({ mac }) => GCE_MAC_ADDRESS_PREFIX.test(mac))) {
      return true;
    }
  }
  return false;
}

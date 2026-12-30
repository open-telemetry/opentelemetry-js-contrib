/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type * as gcpMetadata from 'gcp-metadata';

let loadedMetadata: typeof gcpMetadata | undefined;
let loadingMetadata: Promise<typeof gcpMetadata> | undefined;

export async function getGcpMetadata(): Promise<typeof gcpMetadata> {
  if (typeof require === 'function') {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('gcp-metadata') as typeof gcpMetadata;
  }
  if (loadedMetadata !== undefined) {
    return loadedMetadata;
  }
  loadingMetadata ??= import('gcp-metadata').then(mod => {
    loadedMetadata = mod;
    return mod;
  });
  return loadingMetadata;
}

export function getLoadedGcpMetadata(): typeof gcpMetadata | undefined {
  return loadedMetadata;
}

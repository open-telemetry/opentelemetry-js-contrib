/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { getGcpMetadata, getLoadedGcpMetadata } from './detectors/metadata';

export { gcpDetector } from './detectors';

// Internal - used for tests only
export function resetIsAvailableCache(): void {
  const loaded = getLoadedGcpMetadata();
  if (loaded !== undefined) {
    loaded.resetIsAvailableCache();
    return;
  }
  if (typeof require === 'function') {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const metadata = require('gcp-metadata') as typeof import('gcp-metadata');
    metadata.resetIsAvailableCache();
    return;
  }
  void getGcpMetadata().then(metadata => metadata.resetIsAvailableCache());
}

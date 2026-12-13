/*
 * Copyright The OpenTelemetry Authors
 * Copyright 2023 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Implementation in this file copied from
 * https://github.com/GoogleCloudPlatform/opentelemetry-operations-go/blob/v1.8.0/detectors/gcp/faas.go
 */

import * as metadata from '../metadata';

const ID_METADATA_ATTR = 'id';
const CLOUD_RUN_CONFIG_ENV = 'K_CONFIGURATION';
const CLOUD_FUNCTION_TARGET_ENV = 'FUNCTION_TARGET';
const FAAS_SERVICE_ENV = 'K_SERVICE';
const FAAS_REVISION_ENV = 'K_REVISION';
const REGION_METADATA_ATTR = 'region';

export async function onCloudRun(): Promise<boolean> {
  return process.env[CLOUD_RUN_CONFIG_ENV] !== undefined;
}

export async function onCloudFunctions(): Promise<boolean> {
  return process.env[CLOUD_FUNCTION_TARGET_ENV] !== undefined;
}

/**
 * The name of the Cloud Run or Cloud Function. Check that {@link onCloudRun()} or {@link
 * onCloudFunctions()} is true before calling this, or it may throw exceptions.
 */
export async function faasName(): Promise<string> {
  return lookupEnv(FAAS_SERVICE_ENV);
}

/**
 * The version/revision of the Cloud Run or Cloud Function. Check that {@link onCloudRun()} or
 * {@link onCloudFunctions()} is true before calling this, or it may throw exceptions.
 */
export async function faasVersion(): Promise<string> {
  return lookupEnv(FAAS_REVISION_ENV);
}

/**
 * The ID for the running instance of a Cloud Run or Cloud Function. Check that {@link
 * onCloudRun()} or {@link onCloudFunctions()} is true before calling this, or it may throw
 * exceptions.
 */
export async function faasInstance(): Promise<string> {
  return metadata.instance(ID_METADATA_ATTR);
}

/**
 * The cloud region where the running instance of a Cloud Run or Cloud Function is located.
 * Check that {@link onCloudRun()} or {@link onCloudFunctions()} is true before calling this,
 * or it may throw exceptions.
 */
export async function faasCloudRegion(): Promise<string> {
  const region = await metadata.instance(REGION_METADATA_ATTR);
  return region.slice(region.lastIndexOf('/') + 1);
}

function lookupEnv(key: string): string {
  const val = process.env[key];
  if (val === undefined) {
    throw new Error(`Environment variable ${key} not found`);
  }
  return val;
}

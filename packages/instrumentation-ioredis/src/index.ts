/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

export { IORedisInstrumentation } from './instrumentation';
export type {
  CommandArgs,
  DbStatementMaskingHook,
  DbStatementSerializer,
  IORedisInstrumentationConfig,
  IORedisRequestHookInformation,
  RedisRequestCustomAttributeFunction,
  RedisResponseCustomAttributeFunction,
} from './types';

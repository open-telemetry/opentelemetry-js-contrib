/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { SpanKind } from '@opentelemetry/api';
import type { TelemetryHandler } from '../handler';
import {
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_RETRIEVAL_DOCUMENTS,
  ATTR_GEN_AI_RETRIEVAL_QUERY_TEXT,
  ATTR_GEN_AI_RETRIEVAL_TOP_K,
  GEN_AI_OPERATION_NAME_VALUE_RETRIEVAL,
} from '../semconv';
import type { RetrievalInvocationOptions } from '../types';
import { BaseInvocation } from './base';

/** An in-process retrieval pipeline, not the database request it might make. */
export class RetrievalInvocation extends BaseInvocation {
  constructor(handler: TelemetryHandler, options: RetrievalInvocationOptions) {
    super(GEN_AI_OPERATION_NAME_VALUE_RETRIEVAL, handler, {
      kind: SpanKind.INTERNAL,
      attributes: {
        ...options.attributes,
        [ATTR_GEN_AI_OPERATION_NAME]: GEN_AI_OPERATION_NAME_VALUE_RETRIEVAL,
        ...(Number.isInteger(options.topK) && {
          [ATTR_GEN_AI_RETRIEVAL_TOP_K]: options.topK,
        }),
      },
      context: options.parentContext,
      startTime: options.startTime,
      metricAttributes: options.metricAttributes,
    });
    if (this.shouldCaptureContent() && typeof options.queryText === 'string') {
      this._span.setAttribute(
        ATTR_GEN_AI_RETRIEVAL_QUERY_TEXT,
        options.queryText
      );
    }
  }

  public setDocuments(
    documents: ReadonlyArray<{ id?: string; score?: number }>
  ): void {
    if (this.shouldCaptureContent()) {
      this._span.setAttribute(
        ATTR_GEN_AI_RETRIEVAL_DOCUMENTS,
        JSON.stringify(
          Array.from(documents, ({ id, score }) => ({
            id: typeof id === 'string' ? id : undefined,
            score: Number.isFinite(score) ? score : undefined,
          }))
        )
      );
    }
  }

  protected override _getSemconvMetricAttributes() {
    return {
      [ATTR_GEN_AI_OPERATION_NAME]: GEN_AI_OPERATION_NAME_VALUE_RETRIEVAL,
    };
  }

  protected override _recordMetrics(
    durationSec: number,
    errorType?: string
  ): void {
    this._handler.recordRetrievalDuration(
      durationSec,
      this._getMetricAttributes(errorType),
      this._context
    );
  }
}

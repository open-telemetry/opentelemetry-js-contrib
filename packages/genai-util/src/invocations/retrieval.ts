/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { SpanKind, type HrTime } from '@opentelemetry/api';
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

type RetrievalDocument = { id?: string; score?: number };
type RetrievalDocuments = ReadonlyArray<RetrievalDocument | null | undefined>;

/** An in-process retrieval pipeline, not the database request it might make. */
export class RetrievalInvocation extends BaseInvocation {
  private _documents?: RetrievalDocuments;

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
    if (
      this._contentCaptureMode === 'span_only' &&
      typeof options.queryText === 'string'
    ) {
      this._span.setAttribute(
        ATTR_GEN_AI_RETRIEVAL_QUERY_TEXT,
        options.queryText
      );
    }
  }

  /**
   * Save retrieved documents for a successful invocation. With `span_only`
   * capture, only IDs and finite scores are recorded. Nullish entries are skipped.
   */
  public setDocuments(documents: RetrievalDocuments | null | undefined): this {
    if (this._contentCaptureMode === 'span_only') {
      this._documents = documents ?? undefined;
    }
    return this;
  }

  protected override _onInvocationEnd(
    _endTime: HrTime,
    errorType?: string
  ): void {
    const documents = this._documents;
    this._documents = undefined;
    if (errorType !== undefined || documents === undefined) return;

    const results: RetrievalDocument[] = [];
    try {
      for (const document of documents) {
        if (document == null) continue;
        const { id, score } = document;
        results.push({
          ...(typeof id === 'string' && { id }),
          ...(Number.isFinite(score) && { score }),
        });
      }
    } catch {
      this.getDiag().warn('Could not extract retrieval documents');
      return;
    }
    this._span.setAttribute(ATTR_GEN_AI_RETRIEVAL_DOCUMENTS, results);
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

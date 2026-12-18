/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  InstrumentationBase,
  type InstrumentationConfig,
} from '@opentelemetry/instrumentation';
import {
  ATTR_EXCEPTION_TYPE,
  ATTR_EXCEPTION_MESSAGE,
  ATTR_EXCEPTION_STACKTRACE,
} from '@opentelemetry/semantic-conventions';
import {
  SeverityNumber,
  logs,
  type Attributes,
  type LogRecord,
} from '@opentelemetry/api';
import { hrTime } from '@opentelemetry/core';

/** @knipignore */
import { PACKAGE_NAME, PACKAGE_VERSION } from './version';

export interface GlobalErrorsInstrumentationConfig
  extends InstrumentationConfig {
  /**
   * A callback function for adding custom attributes to the log record when an error is recorded.
   *
   * @param error - The error or string that is being recorded.
   * @returns The attributes to add to the log record.
   */
  applyCustomAttributes?: (error: Error | string) => Attributes;
}

/**
 * @deprecated Use ErrorsInstrumentation from @opentelemetry/browser-instrumentation/experimental/errors.
 */
export class ExceptionInstrumentation extends InstrumentationBase<GlobalErrorsInstrumentationConfig> {
  declare private _onErrorHandler?: (
    event: ErrorEvent | PromiseRejectionEvent
  ) => void;

  constructor(config: GlobalErrorsInstrumentationConfig = {}) {
    super(PACKAGE_NAME, PACKAGE_VERSION, config);
  }

  init() {}

  onError(event: ErrorEvent | PromiseRejectionEvent) {
    const EXCEPTION_EVENT_NAME = 'exception';
    const isRejection = 'reason' in event;
    const error: Error | string | null | undefined = isRejection
      ? event.reason
      : event.error;

    // Browsers deliver an ErrorEvent whose error is null (Chrome, Safari) or
    // undefined (Firefox) for cross-origin script errors ("Script error."),
    // the ResizeObserver loop error and `throw null`, and a promise can be
    // rejected with null or undefined. There is nothing to record, so drop
    // these as undefined always was; null used to make this listener throw.
    if (error === null || error === undefined) {
      this._diag.debug(
        isRejection
          ? 'ignored unhandledrejection event with no reason'
          : 'ignored error event with no error'
      );
      return;
    }

    const logger = logs
      .getLoggerProvider()
      .getLogger(this.instrumentationName, this.instrumentationVersion);

    const config = this.getConfig();
    const customAttributes = config.applyCustomAttributes
      ? config.applyCustomAttributes(error)
      : {};

    let errorAttributes: Attributes = {};

    if (typeof error === 'string') {
      errorAttributes = { [ATTR_EXCEPTION_MESSAGE]: error };
    } else {
      errorAttributes = {
        [ATTR_EXCEPTION_TYPE]: error.name,
        [ATTR_EXCEPTION_MESSAGE]: error.message,
        [ATTR_EXCEPTION_STACKTRACE]: error.stack,
      };
    }

    const errorLog: LogRecord = {
      eventName: EXCEPTION_EVENT_NAME,
      severityNumber: SeverityNumber.ERROR,
      attributes: { ...errorAttributes, ...customAttributes },
      timestamp: hrTime(),
      observedTimestamp: hrTime(),
    };

    logger.emit(errorLog);
  }

  override disable(): void {
    if (this._onErrorHandler) {
      window.removeEventListener('error', this._onErrorHandler);
      window.removeEventListener('unhandledrejection', this._onErrorHandler);
    }
    this._enabled = false;
  }

  override enable(): void {
    if (!this._onErrorHandler) {
      this._onErrorHandler = this.onError.bind(this);
    }
    window.addEventListener('error', this._onErrorHandler);
    window.addEventListener('unhandledrejection', this._onErrorHandler);
    this._enabled = true;
  }
}

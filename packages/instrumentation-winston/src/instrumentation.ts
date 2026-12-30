/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  context,
  trace,
  isSpanContextValid,
  Span,
  SeverityNumber,
} from '@opentelemetry/api';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
  InstrumentationNodeModuleFile,
  isWrapped,
  safeExecuteInTheMiddle,
  readDeclarativeConfig,
} from '@opentelemetry/instrumentation';
import type { ConfigProvider } from '@opentelemetry/api-config';
import type { WinstonInstrumentationConfig } from './types';
import type {
  Winston2LoggerModule,
  Winston2LogMethod,
  Winston3ConfigureMethod,
  Winston3LogMethod,
  Winston3Logger,
} from './internal-types';
/** @knipignore */
import { PACKAGE_NAME, PACKAGE_VERSION } from './version';
import { otelLogLevels } from './otel-levels';
import { severityNumberFromText } from './severity-text';

const winston3Versions = ['>=3 <4'];
const winstonPre3Versions = ['>=1 <3'];
const OTEL_CONTEXT_SYMBOL = Symbol.for(
  'opentelemetry.js.contrib.winston.context'
);

export class WinstonInstrumentation extends InstrumentationBase<WinstonInstrumentationConfig> {
  constructor(config: WinstonInstrumentationConfig = {}) {
    super(PACKAGE_NAME, PACKAGE_VERSION, config);
  }

  /** Merges settings from declarative config into the current config. */
  setConfigProvider(configProvider: ConfigProvider): void {
    const config = readDeclarativeConfig({
      configProvider,
      instrumentationName: this.instrumentationName,
      currentConfig: this.getConfig() as Record<string, unknown>,
      diag: this._diag,
      reader: (own): Partial<WinstonInstrumentationConfig> => ({
        disableLogSending: own.getBoolean('disable_log_sending'),
        disableLogCorrelation: own.getBoolean('disable_log_correlation'),
        logSeverity: this._readLogSeverity(own.getString('log_severity')),
      }),
    });

    if (Object.keys(config).length > 0) {
      this.setConfig({ ...this.getConfig(), ...config });
    }
  }

  /** Maps `log_severity` to a `SeverityNumber`, warning on an unknown name. */
  private _readLogSeverity(
    text: string | undefined
  ): SeverityNumber | undefined {
    if (text === undefined) {
      return undefined;
    }
    const severity = severityNumberFromText(text);
    if (severity === undefined) {
      this._diag.warn(
        `unexpected value for declarative config property "instrumentation/development.js.${this.instrumentationName}.log_severity": expected a severity such as "info" or "warn2", got "${text}"`
      );
    }
    return severity;
  }

  protected init() {
    const winstons3instrumentationNodeModuleDefinition =
      new InstrumentationNodeModuleDefinition(
        'winston',
        winston3Versions,
        moduleExports => moduleExports,
        () => {},
        [
          new InstrumentationNodeModuleFile(
            'winston/lib/winston/logger.js',
            winston3Versions,
            (logger: Winston3Logger) => {
              if (isWrapped(logger.prototype['write'])) {
                this._unwrap(logger.prototype, 'write');
              }
              this._wrap(logger.prototype, 'write', this._getPatchedWrite());

              // Wrap configure
              if (isWrapped(logger.prototype['configure'])) {
                this._unwrap(logger.prototype, 'configure');
              }
              this._wrap(
                logger.prototype,
                'configure',
                this._getPatchedConfigure()
              );

              return logger;
            },
            (logger: Winston3Logger) => {
              if (logger === undefined) return;
              this._unwrap(logger.prototype, 'write');
              this._unwrap(logger.prototype, 'configure');
            }
          ),
        ]
      );

    const winstons2instrumentationNodeModuleDefinition =
      new InstrumentationNodeModuleDefinition(
        'winston',
        winstonPre3Versions,
        moduleExports => moduleExports,
        () => {},
        [
          new InstrumentationNodeModuleFile(
            'winston/lib/winston/logger.js',
            winstonPre3Versions,
            (fileExports: Winston2LoggerModule) => {
              const proto = fileExports.Logger.prototype;

              if (isWrapped(proto.log)) {
                this._unwrap(proto, 'log');
              }
              this._wrap(proto, 'log', this._getPatchedLog());

              return fileExports;
            },
            (fileExports: Winston2LoggerModule) => {
              if (fileExports === undefined) return;
              this._unwrap(fileExports.Logger.prototype, 'log');
            }
          ),
        ]
      );
    return [
      winstons3instrumentationNodeModuleDefinition,
      winstons2instrumentationNodeModuleDefinition,
    ];
  }

  private _callHook(span: Span, record: Record<string, string>) {
    const { logHook } = this.getConfig();

    if (!logHook) {
      return;
    }

    safeExecuteInTheMiddle(
      () => logHook(span, record),
      err => {
        if (err) {
          this._diag.error('error calling logHook', err);
        }
      },
      true
    );
  }

  private _getPatchedWrite() {
    return (original: Winston3LogMethod) => {
      const instrumentation = this;
      return function patchedWrite(
        this: never,
        ...args: Parameters<typeof original>
      ) {
        const record = args[0];
        record[OTEL_CONTEXT_SYMBOL] = context.active();
        instrumentation._handleLogCorrelation(record);
        return original.apply(this, args);
      };
    };
  }

  private _getPatchedLog() {
    return (original: Winston2LogMethod) => {
      const instrumentation = this;
      return function patchedLog(
        this: never,
        ...args: Parameters<typeof original>
      ) {
        const record: Record<string, any> = {};
        instrumentation._handleLogCorrelation(record);
        // Inject in metadata argument
        let isDataInjected = false;
        for (let i = args.length - 1; i >= 0; i--) {
          if (typeof args[i] === 'object') {
            args[i] = Object.assign(args[i], record);
            isDataInjected = true;
            break;
          }
        }
        if (!isDataInjected) {
          const insertAt =
            typeof args[args.length - 1] === 'function'
              ? args.length - 1
              : args.length;

          args.splice(insertAt, 0, record);
        }

        return original.apply(this, args);
      };
    };
  }

  private _getPatchedConfigure() {
    return (original: Winston3ConfigureMethod) => {
      const instrumentation = this;
      return function patchedConfigure(
        this: never,
        ...args: Parameters<typeof original>
      ) {
        const config = instrumentation.getConfig();
        if (!config.disableLogSending) {
          if (args && args.length > 0) {
            // Try to load Winston transport
            try {
              const {
                OpenTelemetryTransportV3,
              } = require('@opentelemetry/winston-transport');
              const originalTransports = args[0].transports;
              let newTransports = Array.isArray(originalTransports)
                ? originalTransports
                : [];
              const transportOptions: Record<string, any> = {};
              if (config.severityMapping) {
                transportOptions.severityMapping = config.severityMapping;
              }
              if (config.logSeverity != null) {
                transportOptions.logSeverity = config.logSeverity;
                const winstonLevel = !config.severityMapping
                  ? instrumentation._winstonLevelFromSeverity(
                      config.logSeverity,
                      args[0].levels
                    )
                  : undefined;
                transportOptions.level =
                  winstonLevel ??
                  instrumentation._getPermissiveLevel(args[0].levels);
              }
              const openTelemetryTransport = new OpenTelemetryTransportV3(
                transportOptions
              );
              if (originalTransports && !Array.isArray(originalTransports)) {
                newTransports = [originalTransports];
              }
              newTransports.push(openTelemetryTransport);
              args[0].transports = newTransports;
            } catch (err) {
              instrumentation._diag.warn(
                '@opentelemetry/winston-transport is not available, log records will not be automatically sent.'
              );
            }
          }
        }
        return original.apply(this, args);
      };
    };
  }

  private _handleLogCorrelation(record: Record<string, string>) {
    if (!this.getConfig().disableLogCorrelation) {
      const span = trace.getSpan(context.active());
      if (span) {
        const spanContext = span.spanContext();
        if (isSpanContextValid(spanContext)) {
          const fields = {
            trace_id: spanContext.traceId,
            span_id: spanContext.spanId,
            trace_flags: `0${spanContext.traceFlags.toString(16)}`,
          };
          const enhancedRecord = Object.assign(record, fields);
          this._callHook(span, enhancedRecord);
          return enhancedRecord;
        }
      }
    }
    return record;
  }

  private _winstonLevelFromSeverity(
    severity: SeverityNumber,
    winstonLevels: { [key: string]: number } | undefined
  ): string | undefined {
    if (winstonLevels) {
      if (isOtelLevels(winstonLevels)) {
        if (severity >= SeverityNumber.FATAL) {
          return 'fatal';
        } else if (severity > SeverityNumber.ERROR) {
          return 'fatal';
        } else if (severity >= SeverityNumber.ERROR) {
          return 'error';
        } else if (severity > SeverityNumber.WARN) {
          return 'error';
        } else if (severity >= SeverityNumber.WARN) {
          return 'warn';
        } else if (severity > SeverityNumber.INFO) {
          return 'warn';
        } else if (severity >= SeverityNumber.INFO) {
          return 'info';
        } else if (severity > SeverityNumber.DEBUG) {
          return 'info';
        } else if (severity >= SeverityNumber.DEBUG) {
          return 'debug';
        } else if (severity > SeverityNumber.TRACE) {
          return 'debug';
        } else if (severity >= SeverityNumber.TRACE) {
          return 'trace';
        }
      } else if (isNpmLevels(winstonLevels)) {
        if (severity >= SeverityNumber.ERROR) {
          return 'error';
        } else if (severity >= SeverityNumber.WARN) {
          return 'warn';
        } else if (severity >= SeverityNumber.INFO) {
          return 'info';
        } else if (severity >= SeverityNumber.DEBUG3) {
          return 'http';
        } else if (severity >= SeverityNumber.DEBUG2) {
          return 'verbose';
        } else if (severity >= SeverityNumber.DEBUG) {
          return 'debug';
        } else if (severity >= SeverityNumber.TRACE) {
          return 'silly';
        }
      } else if (isCliLevels(winstonLevels)) {
        if (severity >= SeverityNumber.ERROR) {
          return 'error';
        } else if (severity >= SeverityNumber.WARN) {
          return 'warn';
        } else if (severity >= SeverityNumber.INFO3) {
          return 'help';
        } else if (severity >= SeverityNumber.INFO2) {
          return 'data';
        } else if (severity >= SeverityNumber.INFO) {
          return 'info';
        } else if (severity >= SeverityNumber.DEBUG) {
          return 'debug';
        } else if (severity >= SeverityNumber.TRACE4) {
          return 'prompt';
        } else if (severity >= SeverityNumber.TRACE3) {
          return 'verbose';
        } else if (severity >= SeverityNumber.TRACE2) {
          return 'input';
        } else if (severity >= SeverityNumber.TRACE) {
          return 'silly';
        }
      } else if (isSyslogLevels(winstonLevels)) {
        if (severity >= SeverityNumber.FATAL2) {
          return 'emerg';
        } else if (severity >= SeverityNumber.FATAL) {
          return 'alert';
        } else if (severity >= SeverityNumber.ERROR2) {
          return 'crit';
        } else if (severity >= SeverityNumber.ERROR) {
          return 'error';
        } else if (severity >= SeverityNumber.WARN) {
          return 'warning';
        } else if (severity >= SeverityNumber.INFO2) {
          return 'notice';
        } else if (severity >= SeverityNumber.INFO) {
          return 'info';
        } else if (severity >= SeverityNumber.TRACE) {
          return 'debug';
        }
      }
      // Unknown level
      this._diag.warn(
        'failed to configure severity with existing winston levels'
      );
    }

    function isOtelLevels(arg: any): boolean {
      if (!arg || typeof arg !== 'object') {
        return false;
      }
      const keys = Object.keys(arg);
      if (keys.length !== 6) {
        return false;
      }
      return keys.every(key => arg[key] === otelLogLevels[key]);
    }

    function isCliLevels(arg: any): boolean {
      return (
        arg &&
        arg.error !== undefined &&
        arg.warn &&
        arg.help &&
        arg.data &&
        arg.info &&
        arg.debug &&
        arg.prompt &&
        arg.verbose &&
        arg.input &&
        arg.silly
      );
    }

    function isNpmLevels(arg: any): boolean {
      return (
        arg &&
        arg.error !== undefined &&
        arg.warn &&
        arg.info &&
        arg.http &&
        arg.verbose &&
        arg.debug &&
        arg.silly
      );
    }

    function isSyslogLevels(arg: any): boolean {
      return (
        arg &&
        arg.emerg !== undefined &&
        arg.alert &&
        arg.crit &&
        arg.error &&
        arg.warning &&
        arg.notice &&
        arg.info &&
        arg.debug
      );
    }

    return;
  }

  private _getPermissiveLevel(
    winstonLevels?: Record<string, number>
  ): string | undefined {
    if (!winstonLevels) {
      return 'silly';
    }
    let maxPriority = -Infinity;
    let permissiveLevel: string | undefined;
    for (const [levelName, levelPriority] of Object.entries(winstonLevels)) {
      if (typeof levelPriority === 'number' && levelPriority > maxPriority) {
        maxPriority = levelPriority;
        permissiveLevel = levelName;
      }
    }
    return permissiveLevel;
  }
}

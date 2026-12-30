/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  diag,
  trace,
  context,
  SpanKind,
  type Attributes,
} from '@opentelemetry/api';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
  isWrapped,
} from '@opentelemetry/instrumentation';
import { IORedisInstrumentationConfig } from './types';
import { IORedisCommand, RedisInterface } from './internal-types';
import {
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_SYSTEM_NAME,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
} from '@opentelemetry/semantic-conventions';
import { DB_SYSTEM_NAME_VALUE_REDIS } from './semconv';
import { safeExecuteInTheMiddle } from '@opentelemetry/instrumentation';
import { endSpan } from './utils';
import {
  createDbStatementSerializer,
  defaultDbStatementMaskingHook,
  defaultDbStatementSerializer,
} from '@opentelemetry/redis-common';

// built once, the option is read per command but the serializer is stateless
const keySerializer = createDbStatementSerializer({ serializeKeys: true });
/** @knipignore */
import { PACKAGE_NAME, PACKAGE_VERSION } from './version';

const DEFAULT_CONFIG: IORedisInstrumentationConfig = {
  requireParentSpan: true,
};

export class IORedisInstrumentation extends InstrumentationBase<IORedisInstrumentationConfig> {
  constructor(config: IORedisInstrumentationConfig = {}) {
    super(PACKAGE_NAME, PACKAGE_VERSION, { ...DEFAULT_CONFIG, ...config });
  }

  override setConfig(config: IORedisInstrumentationConfig = {}) {
    super.setConfig({ ...DEFAULT_CONFIG, ...config });
  }

  init(): InstrumentationNodeModuleDefinition[] {
    return [
      new InstrumentationNodeModuleDefinition(
        'ioredis',
        ['>=2.0.0 <7'],
        (module, moduleVersion?: string) => {
          const moduleExports =
            module[Symbol.toStringTag] === 'Module'
              ? module.default // ESM
              : module; // CommonJS
          if (isWrapped(moduleExports.prototype.sendCommand)) {
            this._unwrap(moduleExports.prototype, 'sendCommand');
          }
          this._wrap(
            moduleExports.prototype,
            'sendCommand',
            this._patchSendCommand(moduleVersion)
          );
          if (isWrapped(moduleExports.prototype.connect)) {
            this._unwrap(moduleExports.prototype, 'connect');
          }
          this._wrap(
            moduleExports.prototype,
            'connect',
            this._patchConnection()
          );
          return module;
        },
        module => {
          if (module === undefined) return;
          const moduleExports =
            module[Symbol.toStringTag] === 'Module'
              ? module.default // ESM
              : module; // CommonJS
          this._unwrap(moduleExports.prototype, 'sendCommand');
          this._unwrap(moduleExports.prototype, 'connect');
        }
      ),
    ];
  }

  /**
   * Patch send command internal to trace requests
   */
  private _patchSendCommand(moduleVersion?: string) {
    return (original: Function) => {
      return this._traceSendCommand(original, moduleVersion);
    };
  }

  private _patchConnection() {
    return (original: Function) => {
      return this._traceConnection(original);
    };
  }

  private _traceSendCommand(original: Function, moduleVersion?: string) {
    const instrumentation = this;
    return function (this: RedisInterface, cmd?: IORedisCommand) {
      if (arguments.length < 1 || typeof cmd !== 'object') {
        return original.apply(this, arguments);
      }
      const config = instrumentation.getConfig();
      const dbStatementSerializer =
        config.dbStatementSerializer ||
        (config.serializeKeys ? keySerializer : defaultDbStatementSerializer);

      const hasNoParentSpan = trace.getSpan(context.active()) === undefined;
      if (config.requireParentSpan === true && hasNoParentSpan) {
        return original.apply(this, arguments);
      }

      const attributes: Attributes = {};

      let operationName = cmd.name;
      const command = cmd as any;

      /**
       * ioredis sets metadata differently for MULTI/EXEC vs pipelines:
       * - MULTI/EXEC: queued commands have inTransaction = true; pipelineIndex tracks order in the transaction.
       * - Pipeline: commands have inTransaction = false; pipelineIndex increments per command (0, 1, 2…).
       *
       * Control commands ('multi'/'exec') are not prefixed.
       * These flags are used to prefix operation names so spans reflect transactional or pipelined commands.
       * Older ioredis versions (<=4.12.x) do not support prefixed operation names for multi/pipeline commands.
       */
      if (
        command.inTransaction &&
        cmd.name !== 'multi' &&
        cmd.name !== 'exec'
      ) {
        operationName = `MULTI ${cmd.name}`;
      } else if (
        command.pipelineIndex != null &&
        cmd.name !== 'multi' &&
        cmd.name !== 'exec'
      ) {
        operationName = `PIPELINE ${cmd.name}`;
      }

      attributes[ATTR_DB_OPERATION_NAME] = operationName;

      const { host, port } = this.options;

      let dbQueryText: string | undefined;
      try {
        dbQueryText = dbStatementSerializer(cmd.name, cmd.args);
      } catch (error) {
        diag.error(
          'ioredis instrumentation: dbStatementSerializer failed',
          error
        );
      }
      if (config.serializeKeys && dbQueryText != null) {
        try {
          dbQueryText = (
            config.maskStatementHook || defaultDbStatementMaskingHook
          )(dbQueryText);
        } catch (e) {
          // do not export the unmasked statement
          dbQueryText = undefined;
          instrumentation._diag.error(
            'maskStatementHook threw an exception',
            e,
            {
              commandName: cmd.name,
            }
          );
        }
      }
      attributes[ATTR_DB_SYSTEM_NAME] = DB_SYSTEM_NAME_VALUE_REDIS;
      if (dbQueryText != null) {
        attributes[ATTR_DB_QUERY_TEXT] = dbQueryText;
      }
      attributes[ATTR_SERVER_ADDRESS] = host;
      attributes[ATTR_SERVER_PORT] = port;
      const span = instrumentation.tracer.startSpan(cmd.name, {
        kind: SpanKind.CLIENT,
        attributes,
      });

      const { requestHook } = config;
      if (requestHook) {
        safeExecuteInTheMiddle(
          () =>
            requestHook(span, {
              moduleVersion,
              cmdName: cmd.name,
              cmdArgs: cmd.args,
            }),
          e => {
            if (e) {
              diag.error('ioredis instrumentation: request hook failed', e);
            }
          },
          true
        );
      }

      try {
        const result = original.apply(this, arguments);

        const origResolve = cmd.resolve;
        /* eslint-disable @typescript-eslint/no-explicit-any */
        cmd.resolve = function (result: any) {
          safeExecuteInTheMiddle(
            () => config.responseHook?.(span, cmd.name, cmd.args, result),
            e => {
              if (e) {
                diag.error('ioredis instrumentation: response hook failed', e);
              }
            },
            true
          );

          endSpan(span, null);
          origResolve(result);
        };

        const origReject = cmd.reject;
        cmd.reject = function (err: Error) {
          endSpan(span, err);
          origReject(err);
        };

        return result;
      } catch (error: any) {
        endSpan(span, error);
        throw error;
      }
    };
  }

  private _traceConnection(original: Function) {
    const instrumentation = this;
    return function (this: RedisInterface) {
      const hasNoParentSpan = trace.getSpan(context.active()) === undefined;
      if (
        instrumentation.getConfig().requireParentSpan === true &&
        hasNoParentSpan
      ) {
        return original.apply(this, arguments);
      }

      const attributes: Attributes = {};
      const { host, port } = this.options;
      attributes[ATTR_DB_SYSTEM_NAME] = DB_SYSTEM_NAME_VALUE_REDIS;
      attributes[ATTR_DB_QUERY_TEXT] = 'connect';
      attributes[ATTR_SERVER_ADDRESS] = host;
      attributes[ATTR_SERVER_PORT] = port;
      const span = instrumentation.tracer.startSpan('connect', {
        kind: SpanKind.CLIENT,
        attributes,
      });

      try {
        const client = original.apply(this, arguments);
        endSpan(span, null);
        return client;
      } catch (error: any) {
        endSpan(span, error);
        throw error;
      }
    };
  }
}

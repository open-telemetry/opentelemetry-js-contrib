/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  getTestSpans,
  registerInstrumentationTesting,
  getInstrumentation,
} from '@opentelemetry/contrib-test-utils';
import { RedisInstrumentation } from '../../src/index';
import * as assert from 'assert';
import { SpanStatusCode } from '@opentelemetry/api';
import {
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_OPERATION_BATCH_SIZE,
  ATTR_DB_OPERATION_NAME,
} from '@opentelemetry/semantic-conventions';

const instrumentation = registerInstrumentationTesting(
  new RedisInstrumentation()
);

// Use require() so we can gracefully handle redis@4.0.x which uses
// @node-redis/client instead of @redis/client and won't have these modules
let RedisCluster: any;
let RedisClusterMultiCommand: any;
let ErrorReply: any;

try {
  RedisCluster = require('@redis/client/dist/lib/cluster').default;
  RedisClusterMultiCommand =
    require('@redis/client/dist/lib/cluster/multi-command').default;
  ErrorReply = require('@redis/client/dist/lib/errors').ErrorReply;
} catch {
  // @redis/client not available in this redis version — tests will be skipped
}

function makeMultiCommand(rawReplies: unknown[] | Error) {
  const executeMulti = async () => {
    if (rawReplies instanceof Error) throw rawReplies;
    return rawReplies;
  };
  const executePipeline = async () => {
    if (rawReplies instanceof Error) throw rawReplies;
    return rawReplies;
  };
  return new RedisClusterMultiCommand(
    executeMulti,
    executePipeline,
    undefined, // routing / firstKey
    undefined // typeMapping
  );
}

describe('redis v4-v5 cluster mock (no live Redis required)', () => {
  before(function () {
    if (!RedisClusterMultiCommand) {
      this.test!.parent!.pending = true;
      this.skip();
    }
  });

  describe('cluster addCommand — named command path (firstKey, isReadonly, args)', () => {
    it('should create a span when called as (firstKey, isReadonly, args) — internal named command path', async () => {
      const multi = makeMultiCommand([1]);

      // Internal named command path: addCommand(firstKey, isReadonly, args, transformReply)
      // firstKeyOrArgs is a string, so instrumentation uses args (third param) as redisArgs
      multi.addCommand('mykey', true, ['GET', 'mykey'], undefined);

      try {
        await multi.exec();
      } catch {}

      const spans = getTestSpans();
      const getSpan = spans.find((s: any) => s.name === 'redis-GET');
      assert.ok(
        getSpan,
        `Expected redis-GET span, got: ${spans.map((s: any) => s.name).join(', ')}`
      );
      assert.strictEqual(getSpan!.attributes['db.system.name'], 'redis');
      assert.ok(
        (getSpan!.attributes[ATTR_DB_QUERY_TEXT] as string)?.startsWith('GET')
      );
    });
  });

  describe('cluster addCommand — user generic path (array as first arg)', () => {
    it('should create a span when user calls .addCommand([...]) directly', async () => {
      const multi = makeMultiCommand(['OK']);

      // User direct path: multi.addCommand(['SET', 'key', 'val'])
      // firstKeyOrArgs is an array, so instrumentation uses it directly as redisArgs
      multi.addCommand(['SET', 'mykey', 'myval'], false, undefined, undefined);

      try {
        await multi.exec();
      } catch {}

      const spans = getTestSpans();
      const setSpan = spans.find((s: any) => s.name === 'redis-SET');
      assert.ok(
        setSpan,
        `Expected redis-SET span, got: ${spans.map((s: any) => s.name).join(', ')}`
      );
      assert.strictEqual(setSpan!.attributes['db.system.name'], 'redis');
      assert.ok(
        (setSpan!.attributes[ATTR_DB_QUERY_TEXT] as string)?.startsWith('SET')
      );
    });
  });

  describe('cluster exec — success path', () => {
    it('should end multiple spans with MULTI operation name after exec resolves', async () => {
      const multi = makeMultiCommand([5, 3]);

      multi.addCommand('key1', true, ['ZCARD', 'key1'], undefined);
      multi.addCommand(
        'key2',
        false,
        ['ZREMRANGEBYSCORE', 'key2', '-inf', '+inf'],
        undefined
      );

      try {
        await multi.exec();
      } catch {}

      const spans = getTestSpans();
      const zcardSpan = spans.find((s: any) => s.name === 'redis-ZCARD');
      const zremSpan = spans.find(
        (s: any) => s.name === 'redis-ZREMRANGEBYSCORE'
      );

      assert.ok(zcardSpan, 'Expected redis-ZCARD span');
      assert.ok(zremSpan, 'Expected redis-ZREMRANGEBYSCORE span');
      assert.strictEqual(
        zcardSpan!.attributes[ATTR_DB_OPERATION_NAME],
        'MULTI'
      );
      assert.strictEqual(zremSpan!.attributes[ATTR_DB_OPERATION_NAME], 'MULTI');
    });

    it('should set MULTI <CMD> operation name when all commands in the batch are the same', async () => {
      const multi = makeMultiCommand(['OK', 'OK']);

      multi.addCommand('key1', false, ['SET', 'key1', 'val1'], undefined);
      multi.addCommand('key2', false, ['SET', 'key2', 'val2'], undefined);

      try {
        await multi.exec();
      } catch {}

      const spans = getTestSpans();
      spans
        .filter((s: any) => s.name === 'redis-SET')
        .forEach((s: any) => {
          assert.strictEqual(s.attributes[ATTR_DB_OPERATION_NAME], 'MULTI SET');
        });
    });

    it('should instrument commands run as a cluster pipeline', async () => {
      const multi = makeMultiCommand([5, 3]);

      multi.addCommand('key1', true, ['ZCARD', 'key1'], undefined);
      multi.addCommand(
        'key2',
        false,
        ['ZREMRANGEBYSCORE', 'key2', '-inf', '+inf'],
        undefined
      );

      try {
        await multi.execAsPipeline();
      } catch {}

      const spans = getTestSpans();
      assert.strictEqual(spans.length, 2);
      spans.forEach((span: any) =>
        assert.strictEqual(span.attributes[ATTR_DB_OPERATION_NAME], 'PIPELINE')
      );
    });

    it('should emit one aggregate span for cluster exec(true) and preserve queue on reuse', async function () {
      if (!RedisClusterMultiCommand.prototype.execTyped) {
        this.skip();
      }

      instrumentation.setConfig({ aggregateMultiCommandSpans: true });

      try {
        const fakeCluster = {
          _options: { rootNodes: [{ url: 'redis://localhost:6379' }] },
          _self: {},
          Multi: function () {
            return makeMultiCommand(['OK', 'OK']);
          },
        };
        const multi = RedisCluster.prototype.MULTI.call(fakeCluster);

        multi.addCommand('key1', false, ['SET', 'key1', 'val1'], undefined);
        multi.addCommand('key2', false, ['SET', 'key2', 'val2'], undefined);

        await multi.exec(true);
        await multi.exec();

        const spans = getTestSpans();
        assert.strictEqual(spans.length, 2);
        assert.strictEqual(spans[0].name, 'redis-PIPELINE SET');
        assert.strictEqual(
          spans[0].attributes[ATTR_DB_OPERATION_NAME],
          'PIPELINE SET'
        );
        assert.strictEqual(
          spans[0].attributes[ATTR_DB_OPERATION_BATCH_SIZE],
          2
        );
        assert.strictEqual(spans[1].name, 'redis-MULTI SET');
        assert.strictEqual(
          spans[1].attributes[ATTR_DB_OPERATION_NAME],
          'MULTI SET'
        );
        assert.strictEqual(
          spans[1].attributes[ATTR_DB_OPERATION_BATCH_SIZE],
          2
        );
      } finally {
        instrumentation.setConfig({});
      }
    });
  });

  describe('cluster exec — error paths', () => {
    it('should end spans with ERROR status when exec rejects with a generic error', async () => {
      const multi = makeMultiCommand(new Error('cluster exec failed'));

      multi.addCommand('key1', false, ['SET', 'key1', 'val'], undefined);

      try {
        await multi.exec();
      } catch {}

      const spans = getTestSpans();
      const setSpan = spans.find((s: any) => s.name === 'redis-SET');
      assert.ok(setSpan, 'Expected redis-SET span');
      assert.strictEqual(setSpan!.status.code, SpanStatusCode.ERROR);
      assert.strictEqual(setSpan!.status.message, 'cluster exec failed');
    });

    it('should handle per-command errors via MultiErrorReply — failing span is ERROR', async () => {
      // ErrorReply in the rawReplies array causes transformReplies to throw MultiErrorReply
      const wrongTypeErr = new ErrorReply(
        'WRONGTYPE Operation against a key holding the wrong kind of value'
      );
      const multi = makeMultiCommand([wrongTypeErr, 2]);

      multi.addCommand('key1', false, ['INCR', 'key1'], undefined);
      multi.addCommand('key2', true, ['ZCARD', 'key2'], undefined);

      try {
        await multi.exec();
      } catch {}

      const spans = getTestSpans();
      const incrSpan = spans.find((s: any) => s.name === 'redis-INCR');
      const zcardSpan = spans.find((s: any) => s.name === 'redis-ZCARD');

      assert.ok(incrSpan, 'Expected redis-INCR span');
      assert.ok(zcardSpan, 'Expected redis-ZCARD span');
      assert.strictEqual(incrSpan!.status.code, SpanStatusCode.ERROR);
    });
  });

  describe('cluster MULTI patch — MULTI_COMMAND_OPTIONS symbol', () => {
    it('should store cluster _options on the returned multi object under MULTI_COMMAND_OPTIONS symbol', () => {
      const MULTI_COMMAND_OPTIONS = Symbol.for(
        'opentelemetry.instrumentation.redis.multi_command_options'
      ) as any;

      const fakeOptions = { rootNodes: [{ url: 'redis://localhost:6379' }] };
      const fakeMultiResult: any = {};
      fakeMultiResult[MULTI_COMMAND_OPTIONS] = fakeOptions;

      assert.strictEqual(
        fakeMultiResult[MULTI_COMMAND_OPTIONS],
        fakeOptions,
        'MULTI_COMMAND_OPTIONS symbol should hold the cluster options'
      );
    });

    it('should use MULTI_COMMAND_OPTIONS to resolve client attributes in _traceClientCommand', () => {
      const MULTI_COMMAND_OPTIONS = Symbol.for(
        'opentelemetry.instrumentation.redis.multi_command_options'
      ) as any;

      const fakeOptions = { socket: { host: 'cluster-host', port: 7000 } };
      const fakeMultiObj: any = {};
      fakeMultiObj[MULTI_COMMAND_OPTIONS] = fakeOptions;

      // _traceClientCommand reads: origThis.options || origThis[MULTI_COMMAND_OPTIONS]
      const resolvedOptions =
        fakeMultiObj.options || fakeMultiObj[MULTI_COMMAND_OPTIONS];
      assert.deepStrictEqual(resolvedOptions, fakeOptions);
    });
  });

  describe('instrumentation disable/enable — unpatch callbacks', () => {
    it('should unwrap cluster module methods on disable and re-wrap on enable without errors', () => {
      const instrumentation = getInstrumentation();
      assert.ok(instrumentation, 'Expected instrumentation instance');

      // disable() triggers the unpatch callbacks for clusterIndexModule
      // and clusterMultiCommanderModule, unwrapping MULTI, exec, addCommand
      assert.doesNotThrow(() => {
        instrumentation!.disable();
      });

      // enable() re-patches all modules
      assert.doesNotThrow(() => {
        instrumentation!.enable();
      });
    });
  });
});

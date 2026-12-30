/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { diag, DiagLogLevel, ROOT_CONTEXT } from '@opentelemetry/api';
import {
  getTestSpans,
  registerInstrumentationTesting,
} from '@opentelemetry/contrib-test-utils';
import { RedisInstrumentation } from '../../src';
import type { MultiErrorReply } from '../../src/v4-v5/internal-types';
import * as assert from 'assert';

import { redisTestConfig, redisTestUrl, shouldTest } from './utils';

const instrumentation = registerInstrumentationTesting(
  new RedisInstrumentation()
);

import { createClient, defineScript } from 'redis';
import type { RedisClientType } from 'redis';
import {
  Span,
  SpanKind,
  SpanStatusCode,
  trace,
  context,
} from '@opentelemetry/api';
import {
  ATTR_DB_SYSTEM_NAME,
  ATTR_DB_OPERATION_BATCH_SIZE,
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_EXCEPTION_MESSAGE,
} from '@opentelemetry/semantic-conventions';
import { RedisResponseCustomAttributeFunction } from '../../src/types';
import { hrTimeToMilliseconds, suppressTracing } from '@opentelemetry/core';

describe('redis v4-v5', () => {
  before(function () {
    // needs to be "function" to have MochaContext "this" context
    if (!shouldTest) {
      // this.skip() workaround
      // https://github.com/mochajs/mocha/issues/2683#issuecomment-375629901
      this.test!.parent!.pending = true;
      this.skip();
    }
  });

  let client: RedisClientType;

  beforeEach(async () => {
    client = createClient({
      url: redisTestUrl,
    });
    await context.with(suppressTracing(context.active()), async () => {
      await client.connect();
    });
  });

  afterEach(async () => {
    await client?.disconnect();
  });

  describe('redis commands', () => {
    it('simple set and get', async () => {
      await client.set('key', 'value');
      const value = await client.get('key');
      assert.strictEqual(value, 'value'); // verify we did not screw up the normal functionality

      const spans = getTestSpans();
      assert.strictEqual(spans.length, 2);

      const setSpan = spans.find(s => s.name.includes('SET'));
      assert.ok(setSpan);
      assert.strictEqual(setSpan?.kind, SpanKind.CLIENT);
      assert.strictEqual(setSpan?.name, 'redis-SET');
      assert.strictEqual(setSpan?.attributes[ATTR_DB_SYSTEM_NAME], 'redis');
      assert.strictEqual(setSpan?.attributes['db.system'], undefined);
      assert.strictEqual(
        setSpan?.attributes[ATTR_DB_QUERY_TEXT],
        'SET key [1 other arguments]'
      );
      assert.strictEqual(
        setSpan?.attributes[ATTR_SERVER_ADDRESS],
        redisTestConfig.host
      );
      assert.strictEqual(
        setSpan?.attributes[ATTR_SERVER_PORT],
        redisTestConfig.port
      );
      assert.strictEqual(setSpan?.attributes[ATTR_DB_OPERATION_NAME], 'SET');

      const getSpan = spans.find(s => s.name.includes('GET'));
      assert.ok(getSpan);
      assert.strictEqual(getSpan?.kind, SpanKind.CLIENT);
      assert.strictEqual(getSpan?.name, 'redis-GET');
      assert.strictEqual(getSpan?.attributes[ATTR_DB_SYSTEM_NAME], 'redis');
      assert.strictEqual(getSpan?.attributes[ATTR_DB_QUERY_TEXT], 'GET key');
      assert.strictEqual(getSpan?.attributes['db.system'], undefined);
      assert.strictEqual(
        getSpan?.attributes[ATTR_SERVER_ADDRESS],
        redisTestConfig.host
      );
      assert.strictEqual(
        getSpan?.attributes[ATTR_SERVER_PORT],
        redisTestConfig.port
      );
    });

    it('send general command', async () => {
      const res = await client.sendCommand(['SET', 'key', 'value']);
      assert.strictEqual(res, 'OK'); // verify we did not screw up the normal functionality

      const [setSpan] = getTestSpans();

      assert.ok(setSpan);
      assert.strictEqual(
        setSpan?.attributes[ATTR_DB_QUERY_TEXT],
        'SET key [1 other arguments]'
      );
      assert.strictEqual(
        setSpan?.attributes[ATTR_SERVER_ADDRESS],
        redisTestConfig.host
      );
      assert.strictEqual(
        setSpan?.attributes[ATTR_SERVER_PORT],
        redisTestConfig.port
      );
      assert.strictEqual(setSpan?.attributes[ATTR_DB_OPERATION_NAME], 'SET');
    });

    it('command with error', async () => {
      await client.set('string-key', 'string-value');
      await assert.rejects(async () => await client.incr('string-key'));

      const [_setSpan, incrSpan] = getTestSpans();

      assert.ok(incrSpan);
      assert.strictEqual(incrSpan?.status.code, SpanStatusCode.ERROR);
      assert.strictEqual(
        incrSpan?.status.message,
        'ERR value is not an integer or out of range'
      );

      const exceptions = incrSpan.events.filter(
        event => event.name === 'exception'
      );
      assert.strictEqual(exceptions.length, 1);
      assert.strictEqual(
        exceptions?.[0].attributes?.[ATTR_EXCEPTION_MESSAGE],
        'ERR value is not an integer or out of range'
      );
    });

    describe('sensitive command sanitization', function () {
      it('redacts CONFIG SET arguments in db.query.text', async function () {
        await client.sendCommand(['CONFIG', 'SET', 'hz', '15']);
        const [span] = getTestSpans();
        assert.strictEqual(
          span?.attributes[ATTR_DB_QUERY_TEXT],
          'CONFIG SET [2 other arguments]'
        );
      });

      it('redacts ACL SETUSER arguments in db.query.text', async function () {
        await client.sendCommand(['ACL', 'SETUSER', 'testuser']);
        const [span] = getTestSpans();
        assert.strictEqual(
          span?.attributes[ATTR_DB_QUERY_TEXT],
          'ACL SETUSER [1 other arguments]'
        );
        await context.with(
          suppressTracing(context.active()),
          async function () {
            await client.sendCommand(['ACL', 'DELUSER', 'testuser']);
          }
        );
      });

      it('redacts GETSET value in db.query.text', async function () {
        await context.with(
          suppressTracing(context.active()),
          async function () {
            await client.set('key', 'initial');
          }
        );
        await client.sendCommand(['GETSET', 'key', 'secret-value']);
        const [span] = getTestSpans();
        assert.strictEqual(
          span?.attributes[ATTR_DB_QUERY_TEXT],
          'GETSET key [1 other arguments]'
        );
      });

      it('redacts PSETEX value in db.query.text', async function () {
        await client.sendCommand(['PSETEX', 'key', '60000', 'secret-value']);
        const [span] = getTestSpans();
        assert.strictEqual(
          span?.attributes[ATTR_DB_QUERY_TEXT],
          'PSETEX key [2 other arguments]'
        );
      });
    });
  });

  describe('client connect', () => {
    it('produces a span', async () => {
      const newClient = createClient({
        url: redisTestUrl,
      });

      after(async () => {
        await newClient.disconnect();
      });

      await newClient.connect();

      const [span] = getTestSpans();

      assert.strictEqual(span.name, 'redis-connect');

      assert.strictEqual(span.attributes['db.system'], undefined);
      assert.strictEqual(span.attributes[ATTR_DB_SYSTEM_NAME], 'redis');
      assert.strictEqual(
        span.attributes[ATTR_SERVER_ADDRESS],
        redisTestConfig.host
      );
      assert.strictEqual(
        span.attributes[ATTR_SERVER_PORT],
        redisTestConfig.port
      );
    });

    it('sets error status on connection failure', async () => {
      const redisURL = `redis://${redisTestConfig.host}:${
        redisTestConfig.port + 1
      }`;
      const newClient = createClient({
        url: redisURL,
      });

      await assert.rejects(newClient.connect());

      const [span] = getTestSpans();

      assert.strictEqual(span.name, 'redis-connect');
      assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
    });

    it('omits basic auth from DB_CONNECTION_STRING span attribute', async () => {
      const redisURL = `redis://myuser:mypassword@${redisTestConfig.host}:${
        redisTestConfig.port + 1
      }`;
      const newClient = createClient({
        url: redisURL,
      });

      await assert.rejects(newClient.connect());

      const [span] = getTestSpans();

      assert.strictEqual(span.name, 'redis-connect');
      assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
      assert.strictEqual(
        span.attributes[ATTR_SERVER_ADDRESS],
        redisTestConfig.host
      );
    });

    it('omits user_pwd query parameter from DB_CONNECTION_STRING span attribute', async () => {
      const redisURL = `redis://${redisTestConfig.host}:${
        redisTestConfig.port + 1
      }?db=mydb&user_pwd=mypassword`;
      const newClient = createClient({
        url: redisURL,
      });

      await assert.rejects(newClient.connect());

      const [span] = getTestSpans();

      assert.strictEqual(span.name, 'redis-connect');
      assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
      assert.strictEqual(
        span.attributes[ATTR_SERVER_ADDRESS],
        redisTestConfig.host
      );
    });

    it('with empty string for client URL, there is no crash and no diag.error', async () => {
      // Note: This messily leaves the diag logger set for other tests.
      const diagErrors = [] as any;
      diag.setLogger(
        {
          verbose() {},
          debug() {},
          info() {},
          warn() {},
          error(...args) {
            diagErrors.push(args);
          },
        },
        DiagLogLevel.WARN
      );

      const newClient = createClient({ url: '' });
      try {
        await newClient.connect();
      } catch (_err) {
        // Ignore. If the test Redis is not at the default port we expect this
        // to error.
      }
      try {
        await newClient.disconnect();
      } catch (_disconnectErr) {
        // Ignore. In redis@4.4.0 and earlier this disconnect throws
        // "The client is closed" if the connect failed.
      }

      const [span] = getTestSpans();
      assert.strictEqual(span.name, 'redis-connect');
      assert.strictEqual(diagErrors.length, 0, "no diag.error's");
    });
  });

  describe('Redis client connect with malformed URL', () => {
    it('malformed URL should reject connection', async () => {
      const client = createClient({
        socket: { host: 'localhost', port: 9999 },
      });

      const opts = (client as any).options;
      if (opts) opts.url = '://malformed-url-no-protocol';

      await assert.rejects(() => client.connect());

      try {
        await client.disconnect();
      } catch {}
    });
  });

  describe('multi (transactions) commands', () => {
    it('multi commands', async () => {
      await client.set('another-key', 'another-value');
      const [setKeyReply, otherKeyValue] = await client
        .multi()
        .set('key', 'value')
        .get('another-key')
        .exec(); // ['OK', 'another-value']

      assert.strictEqual(setKeyReply, 'OK'); // verify we did not screw up the normal functionality
      assert.strictEqual(otherKeyValue, 'another-value'); // verify we did not screw up the normal functionality

      const [setSpan, multiSetSpan, multiGetSpan] = getTestSpans();

      assert.ok(setSpan);

      assert.ok(multiSetSpan);
      assert.strictEqual(multiSetSpan.name, 'redis-SET');
      assert.strictEqual(
        multiSetSpan.attributes[ATTR_DB_QUERY_TEXT],
        'SET key [1 other arguments]'
      );
      assert.strictEqual(
        multiSetSpan?.attributes[ATTR_SERVER_ADDRESS],
        redisTestConfig.host
      );
      assert.strictEqual(
        multiSetSpan?.attributes[ATTR_SERVER_PORT],
        redisTestConfig.port
      );
      assert.strictEqual(
        multiSetSpan?.attributes[ATTR_DB_OPERATION_NAME],
        'MULTI'
      );

      assert.ok(multiGetSpan);
      assert.strictEqual(multiGetSpan.name, 'redis-GET');
      assert.strictEqual(
        multiGetSpan.attributes[ATTR_DB_QUERY_TEXT],
        'GET another-key'
      );
      assert.strictEqual(
        multiGetSpan?.attributes[ATTR_SERVER_ADDRESS],
        redisTestConfig.host
      );
      assert.strictEqual(
        multiGetSpan?.attributes[ATTR_SERVER_PORT],
        redisTestConfig.port
      );
      assert.strictEqual(
        multiGetSpan?.attributes[ATTR_DB_OPERATION_NAME],
        'MULTI'
      );
    });

    it('multi command with generic command', async () => {
      const [setReply] = await client
        .multi()
        .addCommand(['SET', 'key', 'value'])
        .exec();
      assert.strictEqual(setReply, 'OK'); // verify we did not screw up the normal functionality

      const [multiSetSpan] = getTestSpans();
      assert.ok(multiSetSpan);
      assert.strictEqual(
        multiSetSpan.attributes[ATTR_DB_QUERY_TEXT],
        'SET key [1 other arguments]'
      );
      assert.strictEqual(
        multiSetSpan?.attributes[ATTR_SERVER_ADDRESS],
        redisTestConfig.host
      );
      assert.strictEqual(
        multiSetSpan?.attributes[ATTR_SERVER_PORT],
        redisTestConfig.port
      );
      assert.strictEqual(
        multiSetSpan?.attributes[ATTR_DB_OPERATION_NAME],
        'MULTI SET'
      );
    });

    it('multi command with error', async () => {
      let replies;
      try {
        replies = await client.multi().set('key', 'value').incr('key').exec();
      } catch (err) {
        // Starting in redis@4.6.12 `multi().exec()` will *throw* a
        // MultiErrorReply, with `err.replies`, if any of the commands error.
        replies = (err as MultiErrorReply).replies;
      }
      const [setReply, incrReply] = replies;

      assert.strictEqual(setReply, 'OK'); // verify we did not screw up the normal functionality
      assert.ok(incrReply instanceof Error); // verify we did not screw up the normal functionality

      const [multiSetSpan, multiIncrSpan] = getTestSpans();

      assert.ok(multiSetSpan);
      assert.strictEqual(multiSetSpan.status.code, SpanStatusCode.UNSET);

      assert.ok(multiIncrSpan);
      assert.strictEqual(multiIncrSpan.status.code, SpanStatusCode.ERROR);
      assert.strictEqual(
        multiIncrSpan.status.message,
        'ERR value is not an integer or out of range'
      );
    });

    it('multi command that rejects', async () => {
      const watchedKey = 'watched-key';
      await client.watch(watchedKey);
      await client.set(watchedKey, 'a different value');
      try {
        await client.multi().get(watchedKey).exec();
        assert.fail('expected WatchError to be thrown and caught in try/catch');
      } catch (error) {
        assert.ok(error instanceof Error);
      }

      // All the multi spans' status are set to ERROR.
      const [_watchSpan, _setSpan, multiGetSpan] = getTestSpans();
      assert.strictEqual(multiGetSpan?.status.code, SpanStatusCode.ERROR);
      assert.strictEqual(
        multiGetSpan?.status.message,
        'One (or more) of the watched keys has been changed'
      );
    });

    it('duration covers create until server response', async () => {
      await client.set('another-key', 'another-value');
      const multiClient = client.multi();
      let commands: any = multiClient.set('key', 'value');
      // Wait 100ms before adding next command to simulate a long operation.
      // We use 100ms (instead of a smaller value) to avoid test flakiness:
      // setTimeout doesn't guarantee exact timing, but we assume that
      // setTimeout(..., 100) will always take longer than 10ms.
      await new Promise(resolve => setTimeout(resolve, 100));
      commands = commands.get('another-key');
      const [setKeyReply, otherKeyValue] = await commands.exec(); // ['OK', 'another-value']

      assert.strictEqual(setKeyReply, 'OK'); // verify we did not screw up the normal functionality
      assert.strictEqual(otherKeyValue, 'another-value'); // verify we did not screw up the normal functionality

      const [_setSpan, multiSetSpan, multiGetSpan] = getTestSpans();
      // Verify that command spans started when added to multi, not when "sent" to
      // redis server upon exec(). The commands were called with a 100ms gap between
      // them, so it should be reflected in the span start time.
      const startTimeDiff =
        hrTimeToMilliseconds(multiGetSpan.startTime) -
        hrTimeToMilliseconds(multiSetSpan.startTime);
      assert.ok(
        startTimeDiff >= 10,
        `diff of start time should be >= 10 and it's ${startTimeDiff}`
      );

      const endTimeDiff =
        hrTimeToMilliseconds(multiGetSpan.endTime) -
        hrTimeToMilliseconds(multiSetSpan.endTime);
      // spans should all end together when multi response arrives from redis server
      assert.ok(
        endTimeDiff < 10,
        `end times should be close together, diff: ${endTimeDiff}ms`
      );
    });

    it('response hook for multi commands', async () => {
      const responseHook: RedisResponseCustomAttributeFunction = (
        span: Span,
        cmdName: string,
        cmdArgs: Array<string | Buffer>,
        response: unknown
      ) => {
        span.setAttribute('test.cmd.name', cmdName);
        span.setAttribute('test.cmd.args', cmdArgs as string[]);
        span.setAttribute('test.db.response', response as string);
      };
      instrumentation.setConfig({ responseHook });

      await client.set('another-key', 'another-value');
      const [setKeyReply, otherKeyValue] = await client
        .multi()
        .set('key', 'value')
        .get('another-key')
        .exec(); // ['OK', 'another-value']
      assert.strictEqual(setKeyReply, 'OK'); // verify we did not screw up the normal functionality
      assert.strictEqual(otherKeyValue, 'another-value'); // verify we did not screw up the normal functionality

      const [_setSpan, multiSetSpan, multiGetSpan] = getTestSpans();

      assert.ok(multiSetSpan);
      assert.strictEqual(multiSetSpan.attributes['test.cmd.name'], 'SET');
      assert.deepStrictEqual(multiSetSpan.attributes['test.cmd.args'], [
        'key',
        'value',
      ]);
      assert.strictEqual(multiSetSpan.attributes['test.db.response'], 'OK');

      assert.ok(multiGetSpan);
      assert.strictEqual(multiGetSpan.attributes['test.cmd.name'], 'GET');
      assert.deepStrictEqual(multiGetSpan.attributes['test.cmd.args'], [
        'another-key',
      ]);
      assert.strictEqual(
        multiGetSpan.attributes['test.db.response'],
        'another-value'
      );
    });
  });

  describe('aggregate multi command spans', () => {
    beforeEach(() => {
      instrumentation.setConfig({ aggregateMultiCommandSpans: true });
    });

    afterEach(() => {
      instrumentation.setConfig({});
    });

    it('emits one span for a transaction containing the same command', async () => {
      const replies = await client
        .multi()
        .set('key-1', 'value-1')
        .set('key-2', 'value-2')
        .exec();

      assert.deepStrictEqual(replies, ['OK', 'OK']);
      const [span] = getTestSpans();
      assert.strictEqual(getTestSpans().length, 1);
      assert.strictEqual(span.name, 'redis-MULTI SET');
      assert.strictEqual(span.kind, SpanKind.CLIENT);
      assert.strictEqual(span.attributes[ATTR_DB_OPERATION_NAME], 'MULTI SET');
      assert.strictEqual(span.attributes[ATTR_DB_OPERATION_BATCH_SIZE], 2);
      assert.strictEqual(span.attributes[ATTR_DB_SYSTEM_NAME], 'redis');
      assert.strictEqual(span.attributes[ATTR_DB_QUERY_TEXT], undefined);
    });

    it('uses a generic operation name for a transaction containing mixed commands', async () => {
      await context.with(suppressTracing(context.active()), () =>
        client.set('another-key', 'another-value')
      );
      const replies = await client
        .multi()
        .set('key', 'value')
        .get('another-key')
        .exec();

      assert.deepStrictEqual(replies, ['OK', 'another-value']);
      const [span] = getTestSpans();
      assert.strictEqual(getTestSpans().length, 1);
      assert.strictEqual(span.name, 'redis-MULTI');
      assert.strictEqual(span.attributes[ATTR_DB_OPERATION_NAME], 'MULTI');
      assert.strictEqual(span.attributes[ATTR_DB_OPERATION_BATCH_SIZE], 2);
    });

    it('does not mark a single-command transaction as a batch', async () => {
      await client.multi().set('key', 'value').exec();

      const [span] = getTestSpans();
      assert.strictEqual(getTestSpans().length, 1);
      assert.strictEqual(span.name, 'redis-SET');
      assert.strictEqual(span.attributes[ATTR_DB_OPERATION_NAME], 'SET');
      assert.strictEqual(
        span.attributes[ATTR_DB_OPERATION_BATCH_SIZE],
        undefined
      );
      assert.strictEqual(
        span.attributes[ATTR_DB_QUERY_TEXT],
        'SET key [1 other arguments]'
      );
    });

    it('marks an empty transaction as a zero-size batch', async () => {
      await client.multi().exec();

      const [span] = getTestSpans();
      assert.strictEqual(getTestSpans().length, 1);
      assert.strictEqual(span.name, 'redis-MULTI');
      assert.strictEqual(span.attributes[ATTR_DB_OPERATION_NAME], 'MULTI');
      assert.strictEqual(span.attributes[ATTR_DB_OPERATION_BATCH_SIZE], 0);
    });

    it('emits one span for a pipeline', async () => {
      const replies = await client
        .multi()
        .set('key-1', 'value-1')
        .set('key-2', 'value-2')
        .execAsPipeline();

      assert.deepStrictEqual(replies, ['OK', 'OK']);
      const [span] = getTestSpans();
      assert.strictEqual(getTestSpans().length, 1);
      assert.strictEqual(span.name, 'redis-PIPELINE SET');
      assert.strictEqual(
        span.attributes[ATTR_DB_OPERATION_NAME],
        'PIPELINE SET'
      );
      assert.strictEqual(span.attributes[ATTR_DB_OPERATION_BATCH_SIZE], 2);
    });

    it('records transaction command errors on the aggregate span', async () => {
      await context.with(suppressTracing(context.active()), () =>
        client.set('key', 'value')
      );

      let replies;
      try {
        replies = await client
          .multi()
          .set('other-key', 'value')
          .incr('key')
          .exec();
      } catch (error) {
        replies = (error as MultiErrorReply).replies;
      }
      assert.ok(replies[1] instanceof Error);

      const [span] = getTestSpans();
      assert.strictEqual(getTestSpans().length, 1);
      assert.strictEqual(span.name, 'redis-MULTI');
      assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
      assert.strictEqual(
        span.events.filter(event => event.name === 'exception').length,
        1
      );
    });

    it('invokes the response hook once for the aggregate operation', async () => {
      const calls: Array<{
        commandName: string;
        commandArgs: Array<string | Buffer>;
        response: unknown;
      }> = [];
      instrumentation.setConfig({
        aggregateMultiCommandSpans: true,
        responseHook: (_span, commandName, commandArgs, response) =>
          calls.push({ commandName, commandArgs, response }),
      });

      await client.multi().set('key', 'value').get('key').exec();

      assert.deepStrictEqual(calls, [
        {
          commandName: 'MULTI',
          commandArgs: [],
          response: ['OK', 'value'],
        },
      ]);
      assert.strictEqual(getTestSpans().length, 1);
    });

    it('emits one pipeline span and invokes responseHook once for exec(true)', async () => {
      const calls: Array<{
        commandName: string;
        commandArgs: Array<string | Buffer>;
        response: unknown;
      }> = [];
      instrumentation.setConfig({
        aggregateMultiCommandSpans: true,
        responseHook: (_span, commandName, commandArgs, response) =>
          calls.push({ commandName, commandArgs, response }),
      });

      const replies = await client
        .multi()
        .set('key-1', 'value-1')
        .set('key-2', 'value-2')
        .exec(true);

      assert.deepStrictEqual(replies, ['OK', 'OK']);
      const spans = getTestSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].name, 'redis-PIPELINE SET');
      assert.strictEqual(
        spans[0].attributes[ATTR_DB_OPERATION_NAME],
        'PIPELINE SET'
      );
      assert.strictEqual(spans[0].attributes[ATTR_DB_OPERATION_BATCH_SIZE], 2);
      assert.deepStrictEqual(calls, [
        {
          commandName: 'PIPELINE SET',
          commandArgs: [],
          response: ['OK', 'OK'],
        },
      ]);
    });

    it('tracks select() in transaction metadata and responseHook replies', async function () {
      if (typeof client.multi().select !== 'function') {
        this.skip();
      }
      await context.with(suppressTracing(context.active()), () =>
        client.set('select-key', 'select-value')
      );
      const calls: Array<{
        commandName: string;
        commandArgs: Array<string | Buffer>;
        response: unknown;
      }> = [];
      instrumentation.setConfig({
        aggregateMultiCommandSpans: true,
        responseHook: (_span, commandName, commandArgs, response) =>
          calls.push({ commandName, commandArgs, response }),
      });

      const replies = await client.multi().select(0).get('select-key').exec();

      assert.deepStrictEqual(replies, ['OK', 'select-value']);
      const spans = getTestSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].name, 'redis-MULTI');
      assert.strictEqual(spans[0].attributes[ATTR_DB_OPERATION_NAME], 'MULTI');
      assert.strictEqual(spans[0].attributes[ATTR_DB_OPERATION_BATCH_SIZE], 2);
      assert.deepStrictEqual(calls, [
        {
          commandName: 'MULTI',
          commandArgs: [],
          response: ['OK', 'select-value'],
        },
      ]);
    });

    it('tracks configured scripts in transaction metadata', async () => {
      const getKeyScript = Object.assign(
        defineScript({
          NUMBER_OF_KEYS: 1,
          SCRIPT: 'return redis.call("GET", KEYS[1])',
          parseCommand(parser, key: string) {
            parser.push(key);
          },
          transformReply(reply: string) {
            return reply;
          },
        }),
        {
          transformArguments(key: string) {
            return [key];
          },
        }
      );

      const scriptClient = createClient({
        url: redisTestUrl,
        scripts: {
          getKey: getKeyScript,
        },
      });
      await context.with(suppressTracing(context.active()), async () => {
        await scriptClient.connect();
        await scriptClient.set('script-key', 'script-value');
      });

      try {
        const calls: Array<{
          commandName: string;
          commandArgs: Array<string | Buffer>;
          response: unknown;
        }> = [];
        instrumentation.setConfig({
          aggregateMultiCommandSpans: true,
          responseHook: (_span, commandName, commandArgs, response) =>
            calls.push({ commandName, commandArgs, response }),
        });

        const singleReplies = await (scriptClient.multi() as any)
          .getKey('script-key')
          .exec();

        assert.deepStrictEqual(singleReplies, ['script-value']);
        const batchReplies = await (scriptClient.multi() as any)
          .getKey('script-key')
          .getKey('script-key')
          .exec();

        assert.deepStrictEqual(batchReplies, ['script-value', 'script-value']);

        const spans = getTestSpans();
        assert.strictEqual(spans.length, 2);
        assert.strictEqual(spans[0].name, 'redis-EVAL');
        assert.strictEqual(spans[0].attributes[ATTR_DB_OPERATION_NAME], 'EVAL');
        assert.strictEqual(
          spans[0].attributes[ATTR_DB_OPERATION_BATCH_SIZE],
          undefined
        );
        assert.ok(spans[0].attributes[ATTR_DB_QUERY_TEXT]);

        assert.strictEqual(spans[1].name, 'redis-MULTI');
        assert.strictEqual(
          spans[1].attributes[ATTR_DB_OPERATION_NAME],
          'MULTI'
        );
        assert.strictEqual(
          spans[1].attributes[ATTR_DB_OPERATION_BATCH_SIZE],
          2
        );

        assert.strictEqual(calls.length, 2);
        assert.strictEqual(calls[0].commandName, 'EVAL');
        assert.strictEqual(calls[0].response, 'script-value');
        assert.deepStrictEqual(calls[1], {
          commandName: 'MULTI',
          commandArgs: [],
          response: ['script-value', 'script-value'],
        });
      } finally {
        await scriptClient.disconnect();
      }
    });

    it('preserves queue metadata when reusing a multi object', async () => {
      const calls: Array<{
        commandName: string;
        commandArgs: Array<string | Buffer>;
        response: unknown;
      }> = [];
      instrumentation.setConfig({
        aggregateMultiCommandSpans: true,
        responseHook: (_span, commandName, commandArgs, response) =>
          calls.push({ commandName, commandArgs, response }),
      });

      const multi = client.multi().set('reuse-1', 'v1').set('reuse-2', 'v2');

      const firstReplies = await multi.exec();
      const secondReplies = await multi.exec();
      multi.get('reuse-1');
      const thirdReplies = await multi.exec();

      assert.deepStrictEqual(firstReplies, ['OK', 'OK']);
      assert.deepStrictEqual(secondReplies, ['OK', 'OK']);
      assert.deepStrictEqual(thirdReplies, ['OK', 'OK', 'v1']);

      const spans = getTestSpans();
      assert.strictEqual(spans.length, 3);

      assert.strictEqual(spans[0].name, 'redis-MULTI SET');
      assert.strictEqual(spans[0].attributes[ATTR_DB_OPERATION_BATCH_SIZE], 2);

      assert.strictEqual(spans[1].name, 'redis-MULTI SET');
      assert.strictEqual(spans[1].attributes[ATTR_DB_OPERATION_BATCH_SIZE], 2);

      assert.strictEqual(spans[2].name, 'redis-MULTI');
      assert.strictEqual(spans[2].attributes[ATTR_DB_OPERATION_BATCH_SIZE], 3);

      assert.deepStrictEqual(calls, [
        { commandName: 'MULTI SET', commandArgs: [], response: ['OK', 'OK'] },
        { commandName: 'MULTI SET', commandArgs: [], response: ['OK', 'OK'] },
        {
          commandName: 'MULTI',
          commandArgs: [],
          response: ['OK', 'OK', 'v1'],
        },
      ]);
    });

    it('preserves queue metadata across error and skipped-tracing executions', async () => {
      instrumentation.setConfig({
        aggregateMultiCommandSpans: true,
        requireParentSpan: true,
      });

      const multi = client.multi().set('retry-1', 'v1').set('retry-2', 'v2');

      await context.with(ROOT_CONTEXT, async () => {
        const replies = await multi.exec();
        assert.deepStrictEqual(replies, ['OK', 'OK']);
      });
      assert.strictEqual(getTestSpans().length, 0);

      await context.with(suppressTracing(context.active()), async () => {
        await client.watch('watched-reuse-key');
        await client.set('watched-reuse-key', 'changed');
      });

      const parentSpan = trace.getTracer('test').startSpan('parent');
      await context.with(
        trace.setSpan(context.active(), parentSpan),
        async () => {
          await assert.rejects(() => multi.exec());
          const replies = await multi.exec();
          assert.deepStrictEqual(replies, ['OK', 'OK']);
        }
      );
      parentSpan.end();

      const redisSpans = getTestSpans().filter(s => s.name !== 'parent');
      assert.strictEqual(redisSpans.length, 2);
      assert.strictEqual(redisSpans[0].name, 'redis-MULTI SET');
      assert.strictEqual(
        redisSpans[0].attributes[ATTR_DB_OPERATION_BATCH_SIZE],
        2
      );
      assert.strictEqual(redisSpans[0].status.code, SpanStatusCode.ERROR);

      assert.strictEqual(redisSpans[1].name, 'redis-MULTI SET');
      assert.strictEqual(
        redisSpans[1].attributes[ATTR_DB_OPERATION_BATCH_SIZE],
        2
      );
      assert.strictEqual(redisSpans[1].status.code, SpanStatusCode.UNSET);
    });
  });

  describe('config', () => {
    describe('dbStatementSerializer', () => {
      it('custom dbStatementSerializer', async () => {
        const dbStatementSerializer = (
          cmdName: string,
          cmdArgs: Array<string | Buffer>
        ) => {
          return `${cmdName} ${cmdArgs.join(' ')}`;
        };

        instrumentation.setConfig({ dbStatementSerializer });
        await client.set('key', 'value');
        const [span] = getTestSpans();
        assert.strictEqual(
          span.attributes[ATTR_DB_QUERY_TEXT],
          'SET key value'
        );
      });

      it('dbStatementSerializer throws', async () => {
        const dbStatementSerializer = () => {
          throw new Error('dbStatementSerializer error');
        };

        instrumentation.setConfig({ dbStatementSerializer });
        await client.set('key', 'value');
        const [span] = getTestSpans();
        assert.ok(span);
        assert.ok(!('db.statement' in span.attributes));
        assert.ok(!(ATTR_DB_QUERY_TEXT in span.attributes));
      });
    });

    describe('responseHook', () => {
      it('valid response hook', async () => {
        const responseHook: RedisResponseCustomAttributeFunction = (
          span: Span,
          cmdName: string,
          cmdArgs: Array<string | Buffer>,
          response: unknown
        ) => {
          span.setAttribute('test.cmd.name', cmdName);
          span.setAttribute('test.cmd.args', cmdArgs as string[]);
          span.setAttribute('test.db.response', response as string);
        };
        instrumentation.setConfig({ responseHook });
        await client.set('key', 'value');
        const [span] = getTestSpans();
        assert.ok(span);
        assert.strictEqual(span.attributes['test.cmd.name'], 'SET');
        assert.deepStrictEqual(span.attributes['test.cmd.args'], [
          'key',
          'value',
        ]);
        assert.strictEqual(span.attributes['test.db.response'], 'OK');
      });

      it('responseHook throws', async () => {
        const responseHook = () => {
          throw new Error('responseHook error');
        };
        instrumentation.setConfig({ responseHook });
        const res = await client.set('key', 'value');
        assert.strictEqual(res, 'OK'); // package is still functional
        const [span] = getTestSpans();
        assert.ok(span);
      });
    });

    describe('requireParentSpan', () => {
      it('set to true', async () => {
        instrumentation.setConfig({ requireParentSpan: true });

        // no parent span => no redis span
        context.with(ROOT_CONTEXT, async () => {
          const res = await client.set('key', 'value');
          assert.strictEqual(res, 'OK'); // verify we did not screw up the normal functionality
          assert.ok(getTestSpans().length === 0);
        });

        // has ambient span => redis span
        const span = trace.getTracer('test').startSpan('test span');
        await context.with(trace.setSpan(context.active(), span), async () => {
          const res = await client.set('key', 'value');
          assert.strictEqual(res, 'OK'); // verify we did not screw up the normal functionality
          assert.ok(getTestSpans().length === 1);
        });
        span.end();
      });
    });
  });

  describe('pipeline commands', () => {
    it('should trace all commands in a pipeline with a mixed set of commands', async () => {
      await client.set('another-key', 'another-value');

      const [setKeyReply, otherKeyValue] = await client
        .multi()
        .set('key', 'value')
        .get('another-key')
        .execAsPipeline();

      assert.strictEqual(setKeyReply, 'OK');
      assert.strictEqual(otherKeyValue, 'another-value');

      const [setSpan, pipelineSetSpan, pipelineGetSpan] = getTestSpans();

      assert.ok(setSpan);

      assert.ok(pipelineSetSpan);
      assert.strictEqual(pipelineSetSpan.name, 'redis-SET');
      assert.strictEqual(
        pipelineSetSpan.attributes[ATTR_DB_QUERY_TEXT],
        'SET key [1 other arguments]'
      );
      assert.strictEqual(
        pipelineSetSpan.attributes[ATTR_DB_OPERATION_NAME],
        'PIPELINE'
      );

      assert.ok(pipelineGetSpan);
      assert.strictEqual(pipelineGetSpan.name, 'redis-GET');
      assert.strictEqual(
        pipelineGetSpan.attributes[ATTR_DB_QUERY_TEXT],
        'GET another-key'
      );
      assert.strictEqual(
        pipelineGetSpan.attributes[ATTR_DB_OPERATION_NAME],
        'PIPELINE'
      );
    });

    it('should trace all commands in a pipeline with a same set of commands', async () => {
      const [setReply] = await client
        .multi()
        .addCommand(['SET', 'key', 'value'])
        .execAsPipeline();

      assert.strictEqual(setReply, 'OK');

      const [pipelineSetSpan] = getTestSpans();
      assert.ok(pipelineSetSpan);
      assert.strictEqual(
        pipelineSetSpan.attributes[ATTR_DB_QUERY_TEXT],
        'SET key [1 other arguments]'
      );
      assert.strictEqual(
        pipelineSetSpan.attributes[ATTR_DB_OPERATION_NAME],
        'PIPELINE SET'
      );
    });
  });
});

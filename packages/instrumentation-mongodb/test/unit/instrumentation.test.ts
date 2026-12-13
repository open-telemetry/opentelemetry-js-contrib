/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { MongoDBInstrumentation } from '../../src';

describe('DbStatementSerializer', () => {
  let instrumentation: MongoDBInstrumentation;

  beforeEach(() => {
    instrumentation = new MongoDBInstrumentation();
  });

  const testDefaultDbStatementSerialization = (
    commandObj: Record<string, unknown>,
    config: any
  ): string => {
    instrumentation.setConfig(config);
    return (instrumentation as any)._defaultDbStatementSerializer(commandObj);
  };

  describe('default db statement serialization', () => {
    it('should handle deeply nested objects without stack overflow', () => {
      // Create a deeply nested object that could cause stack overflow
      let deeplyNested: any = { value: 'test' };
      for (let i = 0; i < 500; i++) {
        deeplyNested = { level: i, nested: deeplyNested };
      }

      const commandObj = {
        insert: 'test-collection',
        documents: [deeplyNested],
      };

      const result = testDefaultDbStatementSerialization(commandObj, {
        enhancedDatabaseReporting: false,
      });

      assert(typeof result === 'string', 'Result should be a string');
      assert(result!.length > 0, 'Result should not be empty');
    });

    it('should handle circular references gracefully with replacer function', () => {
      // Create an object with circular reference
      const circularObj: any = { a: 1, b: 2 };
      circularObj.circular = circularObj;

      const commandObj = {
        insert: 'test-collection',
        documents: [circularObj],
      };

      const result = testDefaultDbStatementSerialization(commandObj, {
        enhancedDatabaseReporting: false,
      });

      assert(typeof result === 'string', 'Result should be a string');
      assert(result.length > 0, 'Result should not be empty');

      const parsed = JSON.parse(result);
      assert.strictEqual(parsed.insert, '?', 'Values should be scrubbed');
      assert.strictEqual(
        parsed.documents[0].circular,
        '[Circular]',
        'Circular reference should be marked as [Circular]'
      );
    });

    it('should handle enhancedDatabaseReporting: true with circular references', () => {
      const circularObj: any = { a: 1 };
      circularObj.circular = circularObj;

      const commandObj = {
        insert: 'test-collection',
        documents: [circularObj],
      };

      // With enhancedDatabaseReporting: true, it uses simple JSON.stringify which should throw
      assert.throws(
        () => {
          testDefaultDbStatementSerialization(commandObj, {
            enhancedDatabaseReporting: true,
          });
        },
        /Converting circular structure to JSON/,
        'Should throw on circular references with enhancedDatabaseReporting: true'
      );
    });

    it('should scrub values when enhancedDatabaseReporting is false', () => {
      const commandObj = {
        insert: 'test-collection',
        documents: [{ name: 'John', age: 30 }],
      };

      const result = testDefaultDbStatementSerialization(commandObj, {
        enhancedDatabaseReporting: false,
      });

      const expected = JSON.stringify({
        insert: '?',
        documents: [{ name: '?', age: '?' }],
      });

      assert.strictEqual(result, expected, 'All values should be scrubbed');
    });

    it('should not scrub values when enhancedDatabaseReporting is true', () => {
      const commandObj = {
        insert: 'test-collection',
        documents: [{ name: 'John', age: 30 }],
      };

      const expected = JSON.stringify(commandObj);
      const actualResult = testDefaultDbStatementSerialization(commandObj, {
        enhancedDatabaseReporting: true,
      });

      assert.strictEqual(
        actualResult,
        expected,
        'Values should not be scrubbed'
      );
    });

    it('should handle arrays properly', () => {
      const commandObj = {
        find: 'users',
        filter: { $or: ['condition1', 'condition2', { nested: 'value' }] },
      };

      const result = testDefaultDbStatementSerialization(commandObj, {
        enhancedDatabaseReporting: false,
      });

      const expected = JSON.stringify({
        find: '?',
        filter: { $or: ['?', '?', { nested: '?' }] },
      });

      assert.strictEqual(result, expected, 'Array values should be scrubbed');
    });

    it('should handle objects properly', () => {
      const commandObj = {
        filter: { category: 'electronics' },
        update: { $set: { price: 299.99, available: true } },
      };

      const result = testDefaultDbStatementSerialization(commandObj, {
        enhancedDatabaseReporting: false,
      });

      const expected = JSON.stringify({
        filter: { category: '?' },
        update: { $set: { price: '?', available: '?' } },
      });

      assert.strictEqual(result, expected, 'Object values should be scrubbed');
    });

    it('should handle bigint values', () => {
      const commandObj = {
        insert: 'analytics',
        documents: [
          {
            userId: BigInt(123456789012345),
            timestamp: BigInt(Date.now()),
          },
        ],
      };

      const result = testDefaultDbStatementSerialization(commandObj, {
        enhancedDatabaseReporting: false,
      });

      const expected = JSON.stringify({
        insert: '?',
        documents: [{ userId: '?', timestamp: '?' }],
      });

      assert.strictEqual(result, expected, 'BigInt values should be scrubbed');
    });

    it('should handle deep nested objects', () => {
      const commandObj = {
        aggregate: 'orders',
        pipeline: [
          {
            $match: {
              user: {
                profile: {
                  preferences: {
                    notifications: {
                      email: true,
                      sms: false,
                      push: {
                        enabled: true,
                        frequency: 'daily',
                        categories: ['updates', 'promotions'],
                      },
                    },
                  },
                },
              },
            },
          },
        ],
      };

      const result = testDefaultDbStatementSerialization(commandObj, {
        enhancedDatabaseReporting: false,
      });

      const expected = JSON.stringify({
        aggregate: '?',
        pipeline: [
          {
            $match: {
              user: {
                profile: {
                  preferences: {
                    notifications: {
                      email: '?',
                      sms: '?',
                      push: {
                        enabled: '?',
                        frequency: '?',
                        categories: ['?', '?'],
                      },
                    },
                  },
                },
              },
            },
          },
        ],
      });

      assert.strictEqual(
        result,
        expected,
        'Deep nested values should be scrubbed while preserving structure'
      );
    });

    it('should handle string values', () => {
      const commandObj = {
        find: 'messages',
        filter: { content: 'hello world', sender: 'user123' },
        sort: { timestamp: -1 },
      };

      const result = testDefaultDbStatementSerialization(commandObj, {
        enhancedDatabaseReporting: false,
      });

      const expected = JSON.stringify({
        find: '?',
        filter: { content: '?', sender: '?' },
        sort: { timestamp: '?' },
      });

      assert.strictEqual(result, expected, 'String values should be scrubbed');
    });
  });
});

describe('_patchEnd', () => {
  let instrumentation: MongoDBInstrumentation;

  beforeEach(() => {
    instrumentation = new MongoDBInstrumentation();
  });

  afterEach(() => {
    instrumentation.disable();
  });

  function createMockSpan() {
    let endCallCount = 0;
    let setStatusCallCount = 0;
    let lastStatus: any = null;

    return {
      end: () => {
        endCallCount++;
      },
      setStatus: (status: any) => {
        setStatusCallCount++;
        lastStatus = status;
      },
      recordException: () => {},
      setAttribute: () => {},
      setAttributes: () => {},
      addEvent: () => {},
      isRecording: () => endCallCount === 0,
      getEndCallCount: () => endCallCount,
      getSetStatusCallCount: () => setStatusCallCount,
      getLastStatus: () => lastStatus,
    };
  }

  // https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2788
  describe('double callback invocation guard', () => {
    it('should only call span.end() once even when callback is invoked multiple times', () => {
      const mockSpan = createMockSpan();
      let resultHandlerCallCount = 0;

      const resultHandler = () => {
        resultHandlerCallCount++;
        return 'result';
      };

      const patchedEnd = (instrumentation as any)._patchEnd(
        mockSpan,
        resultHandler,
        123,
        'find'
      );

      patchedEnd(null, { ok: 1 });
      patchedEnd(null, { ok: 1 });
      patchedEnd(null, { ok: 1 });

      assert.strictEqual(mockSpan.getEndCallCount(), 1);
      assert.strictEqual(resultHandlerCallCount, 3);
    });

    it('should only set error status once when callback is invoked multiple times with error', () => {
      const mockSpan = createMockSpan();
      const resultHandler = () => 'result';

      const patchedEnd = (instrumentation as any)._patchEnd(
        mockSpan,
        resultHandler,
        123,
        'find'
      );

      const testError = new Error('Connection timeout');
      patchedEnd(testError);
      patchedEnd(testError);
      patchedEnd(testError);

      assert.strictEqual(mockSpan.getSetStatusCallCount(), 1);
      assert.strictEqual(mockSpan.getEndCallCount(), 1);
      assert.strictEqual(mockSpan.getLastStatus().code, 2);
      assert.strictEqual(
        mockSpan.getLastStatus().message,
        'Connection timeout'
      );
    });

    it('should handle undefined span gracefully on multiple invocations', () => {
      let resultHandlerCallCount = 0;
      const resultHandler = () => {
        resultHandlerCallCount++;
        return 'result';
      };

      const patchedEnd = (instrumentation as any)._patchEnd(
        undefined,
        resultHandler,
        123,
        'find'
      );

      assert.doesNotThrow(() => {
        patchedEnd(null, { ok: 1 });
        patchedEnd(null, { ok: 1 });
        patchedEnd(null, { ok: 1 });
      });
      assert.strictEqual(resultHandlerCallCount, 3);
    });

    it('should only update metrics once for endSessions command', () => {
      const mockSpan = createMockSpan();
      let metricsAddCallCount = 0;

      (instrumentation as any)._connectionsCount = {
        add: () => {
          metricsAddCallCount++;
        },
      };
      (instrumentation as any)._poolName = 'mongodb://localhost:27017/test';

      const patchedEnd = (instrumentation as any)._patchEnd(
        mockSpan,
        () => 'result',
        123,
        'endSessions'
      );

      patchedEnd(null, { ok: 1 });
      patchedEnd(null, { ok: 1 });
      patchedEnd(null, { ok: 1 });

      assert.strictEqual(metricsAddCallCount, 1);
      assert.strictEqual(mockSpan.getEndCallCount(), 1);
    });

    it('should handle mixed success and error calls correctly', () => {
      const mockSpan = createMockSpan();
      let resultHandlerCallCount = 0;
      const resultHandler = () => {
        resultHandlerCallCount++;
      };

      const patchedEnd = (instrumentation as any)._patchEnd(
        mockSpan,
        resultHandler,
        123,
        'find'
      );

      patchedEnd(null, { ok: 1 });
      patchedEnd(new Error('Late error 1'));
      patchedEnd(new Error('Late error 2'));

      assert.strictEqual(mockSpan.getEndCallCount(), 1);
      assert.strictEqual(mockSpan.getSetStatusCallCount(), 0);
      assert.strictEqual(resultHandlerCallCount, 3);
    });
  });
});

describe('collection name for commands sent to the $cmd namespace', () => {
  let instrumentation: MongoDBInstrumentation;
  const connectionCtx = { address: '127.0.0.1:27017' };
  const cmdNs = { db: 'app', collection: '$cmd' };

  beforeEach(() => {
    instrumentation = new MongoDBInstrumentation();
  });

  afterEach(() => {
    instrumentation.disable();
  });

  const getV4Attributes = (ns: any, cmd: any, operation: string) =>
    (instrumentation as any)._getV4SpanAttributes(
      connectionCtx,
      ns,
      cmd,
      operation
    );

  const getV3Attributes = (ns: string, cmd: any, operation?: string) =>
    (instrumentation as any)._getV3SpanAttributes(
      ns,
      { s: { host: 'localhost', port: 27017 } },
      cmd,
      operation
    );

  const getSpanName = (attributes: any) =>
    (instrumentation as any)._spanNameFromAttrs(attributes);

  describe('v4', () => {
    it('should resolve the collection for findAndModify', () => {
      const attributes = getV4Attributes(
        cmdNs,
        {
          findAndModify: 'users',
          query: { userId: '123' },
          update: { $set: { name: 'Alice' } },
        },
        'findAndModify'
      );

      assert.strictEqual(attributes['db.collection.name'], 'users');
      assert.strictEqual(attributes['db.operation.name'], 'findAndModify');
      assert.strictEqual(attributes['db.namespace'], 'app');
      assert.strictEqual(getSpanName(attributes), 'findAndModify users');
    });

    it('should resolve the collection for aggregate, distinct and count', () => {
      const aggregate = getV4Attributes(
        cmdNs,
        { aggregate: 'orders', pipeline: [] },
        'aggregate'
      );
      assert.strictEqual(aggregate['db.collection.name'], 'orders');
      assert.strictEqual(getSpanName(aggregate), 'aggregate orders');

      const distinct = getV4Attributes(
        cmdNs,
        { distinct: 'products', key: 'sku' },
        'distinct'
      );
      assert.strictEqual(distinct['db.collection.name'], 'products');

      const count = getV4Attributes(
        cmdNs,
        { count: 'logs', query: {} },
        'count'
      );
      assert.strictEqual(count['db.collection.name'], 'logs');
    });

    it('should resolve the collection for raw find, insert, update and delete', () => {
      const commands: Array<[string, Record<string, unknown>]> = [
        ['find', { find: 'users', filter: {} }],
        ['insert', { insert: 'users', documents: [{ a: 1 }] }],
        ['update', { update: 'users', updates: [{ q: {}, u: {} }] }],
        ['delete', { delete: 'users', deletes: [{ q: {}, limit: 1 }] }],
      ];

      for (const [operation, command] of commands) {
        const attributes = getV4Attributes(cmdNs, command, operation);
        assert.strictEqual(attributes['db.collection.name'], 'users');
        assert.strictEqual(getSpanName(attributes), `${operation} users`);
      }
    });

    it('should not report $cmd for database-level commands', () => {
      const attributes = getV4Attributes(
        cmdNs,
        { dropDatabase: 1 },
        'dropDatabase'
      );

      assert.strictEqual(attributes['db.collection.name'], undefined);
      assert.strictEqual(getSpanName(attributes), 'dropDatabase');
    });

    it('should not report $cmd for database-level aggregate (aggregate: 1)', () => {
      const attributes = getV4Attributes(
        cmdNs,
        { aggregate: 1, pipeline: [] },
        'aggregate'
      );

      assert.strictEqual(attributes['db.collection.name'], undefined);
      assert.strictEqual(getSpanName(attributes), 'aggregate');
    });

    it('should not use a string command argument that is not a collection', () => {
      const dropUser = getV4Attributes(
        cmdNs,
        { dropUser: 'alice@example.com' },
        'dropUser'
      );
      assert.strictEqual(dropUser['db.collection.name'], undefined);
      assert.strictEqual(getSpanName(dropUser), 'dropUser');

      const rename = getV4Attributes(
        cmdNs,
        { renameCollection: 'app.users', to: 'app.people' },
        'renameCollection'
      );
      assert.strictEqual(rename['db.collection.name'], undefined);
    });

    it('should keep the namespace collection when it is not $cmd', () => {
      const attributes = getV4Attributes(
        { db: 'app', collection: 'users' },
        { insert: 'users', documents: [{ a: 1 }] },
        'insert'
      );

      assert.strictEqual(attributes['db.collection.name'], 'users');
      assert.strictEqual(getSpanName(attributes), 'insert users');
    });
  });

  describe('v3', () => {
    it('should resolve the collection for findandmodify (lowercase key)', () => {
      const attributes = getV3Attributes(
        'app.$cmd',
        { findandmodify: 'users', query: {} },
        'findAndModify'
      );

      assert.strictEqual(attributes['db.collection.name'], 'users');
      assert.strictEqual(getSpanName(attributes), 'findAndModify users');
    });

    it('should not report $cmd for database-level commands', () => {
      const attributes = getV3Attributes(
        'app.$cmd',
        { dropDatabase: 1 },
        undefined
      );

      assert.strictEqual(attributes['db.collection.name'], undefined);
    });

    it('should not use a string command argument that is not a collection', () => {
      const attributes = getV3Attributes(
        'app.$cmd',
        { dropUser: 'alice@example.com' },
        undefined
      );

      assert.strictEqual(attributes['db.collection.name'], undefined);
    });

    it('should keep the namespace collection when it is not $cmd', () => {
      const attributes = getV3Attributes(
        'app.users',
        { q: { a: 1 } },
        'update'
      );

      assert.strictEqual(attributes['db.collection.name'], 'users');
      assert.strictEqual(getSpanName(attributes), 'update users');
    });
  });
});

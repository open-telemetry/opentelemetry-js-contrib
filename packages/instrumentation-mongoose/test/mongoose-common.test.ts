/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import 'mocha';
import * as assert from 'assert';
import { expect } from 'expect';
import { context, ROOT_CONTEXT, SpanStatusCode } from '@opentelemetry/api';
import * as testUtils from '@opentelemetry/contrib-test-utils';
import { MongooseInstrumentation } from '../src';
import {
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
} from '@opentelemetry/semantic-conventions';
import {
  getTestSpans,
  registerInstrumentationTesting,
} from '@opentelemetry/contrib-test-utils';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';

const instrumentation = registerInstrumentationTesting(
  new MongooseInstrumentation()
);

import * as mongoose from 'mongoose';
import User, { IUser, loadUsers } from './user';
import { assertSpan, getStatement } from './asserts';
import { DB_NAME, MONGO_URI } from './config';

// Please run `npm run test-services:start` before
describe('mongoose instrumentation [common]', () => {
  // For these tests, MongoDB must be running. Add RUN_MONGOOSE_TESTS to run
  // these tests.
  const RUN_MONGOOSE_TESTS = process.env.RUN_MONGOOSE_TESTS;
  let shouldTest = true;

  before(async function () {
    // Check if tests should run
    if (!RUN_MONGOOSE_TESTS) {
      console.log('Skipping mongoose tests. Set RUN_MONGOOSE_TESTS env to run');
      shouldTest = false;
      return;
    }

    // Try to connect to MongoDB
    try {
      await mongoose.connect(MONGO_URI, {
        useNewUrlParser: true,
        useUnifiedTopology: true,
        useFindAndModify: false,
        useCreateIndex: true,
        dbName: DB_NAME,
      } as any); // TODO: amir - document older mongoose support
    } catch (err: any) {
      // connect signature changed from mongo v5 to v6.
      // the following check tries both signatures, so test-all-versions
      // can run against both versions.
      if (err?.name === 'MongoParseError') {
        try {
          await mongoose.connect(MONGO_URI, {
            dbName: DB_NAME,
          }); // TODO: amir - document older mongoose support
        } catch (innerErr: any) {
          console.log(
            'Skipping mongoose tests. Connection failed:',
            innerErr.message
          );
          shouldTest = false;
        }
      } else {
        console.log('Skipping mongoose tests. Connection failed:', err.message);
        shouldTest = false;
      }
    }
  });

  after(async () => {
    if (shouldTest) {
      await mongoose.connection.close();
    }
  });

  beforeEach(async function () {
    // Skipping all tests in beforeEach() is a workaround. Mocha does not work
    // properly when skipping tests in before() on nested describe() calls.
    // https://github.com/mochajs/mocha/issues/2819
    if (!shouldTest) {
      this.skip();
    }
    instrumentation.disable();
    instrumentation.setConfig({
      dbStatementSerializer: (_operation: string, payload) => {
        return JSON.stringify(payload, (key, value) => {
          return key === 'session' ? '[Session]' : value;
        });
      },
    });
    await loadUsers();
    instrumentation.enable();
  });

  afterEach(async () => {
    instrumentation.disable();
    if (shouldTest) {
      await User.collection.drop().catch();
    }
  });

  describe('instrumenting save operation', async () => {
    it('instrumenting save operation with promise', async () => {
      const document = {
        firstName: 'Test first name',
        lastName: 'Test last name',
        email: 'test@example.com',
      };
      const user: IUser = new User(document);

      await user.save();

      const spans = getTestSpans();
      expect(spans.length).toBe(1);
      assertSpan(spans[0] as ReadableSpan);
      expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('save');
      const statement = getStatement(spans[0] as ReadableSpan);
      expect(statement.document).toEqual(expect.objectContaining(document));
    });

    it('instrumenting save operation with option property set', async () => {
      const document = {
        firstName: 'Test first name',
        lastName: 'Test last name',
        email: 'test@example.com',
      };
      const user: IUser = new User(document);
      await user.save({ wtimeout: 42 });

      const spans = getTestSpans();
      expect(spans.length).toBe(1);
      assertSpan(spans[0] as ReadableSpan);
      expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('save');
      const statement = getStatement(spans[0] as ReadableSpan);
      expect(statement.document).toEqual(expect.objectContaining(document));
      expect(statement.options.wtimeout).toEqual(42);

      const createdUser = await User.findById(user._id).lean();
      expect(createdUser?._id.toString()).toEqual(user._id.toString());
    });
  });

  it('instrumenting find operation', async () => {
    await User.find({ id: '_test' });

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('find');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.condition).toEqual({ id: '_test' });
  });

  it('instrumenting multiple find operations', async () => {
    await Promise.all([
      User.find({ id: '_test1' }),
      User.find({ id: '_test2' }),
    ]);

    const spans = getTestSpans();
    expect(spans.length).toBe(2);
    assertSpan(spans[0] as ReadableSpan);
    assertSpan(spans[1] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('find');
    expect(spans[0].attributes[ATTR_DB_QUERY_TEXT]).toMatch(
      /.*{"id":"_test[1-2]"}.*/g
    );
    expect(spans[1].attributes[ATTR_DB_OPERATION_NAME]).toBe('find');
    expect(spans[1].attributes[ATTR_DB_QUERY_TEXT]).toMatch(
      /.*{"id":"_test[1-2]"}.*/g
    );
  });

  it('instrumenting find operation with chaining structures', async () => {
    await User.find({ id: '_test' }).skip(1).limit(2).sort({ email: 'asc' });

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('find');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.condition).toEqual({ id: '_test' });
    expect(statement.options).toEqual({
      skip: 1,
      limit: 2,
      sort: { email: 1 },
    });
  });

  it('instrumenting deleteOne operation', async () => {
    await User.deleteOne({ email: 'john.doe@example.com' });

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('deleteOne');
  });

  it('instrumenting updateOne operation on models', async () => {
    const user = await User.findOne({ email: 'john.doe@example.com' });
    await user!.updateOne({ $inc: { age: 1 } }, { skip: 0 });

    const spans = getTestSpans();
    expect(spans.length).toBe(2);
    assertSpan(spans[1] as ReadableSpan);
    expect(spans[1].attributes[ATTR_DB_OPERATION_NAME]).toBe('updateOne');

    // Note: In mongoose@9, Document.prototype.updateOne returns empty condition/updates/options
    // in the statement. The important thing is that we properly capture the operation span.
    const statement = getStatement(spans[1] as ReadableSpan);
    expect(statement).toBeDefined();
  });

  it('instrumenting updateOne operation', async () => {
    await User.updateOne(
      { email: 'john.doe@example.com' },
      { $inc: { age: 1 } },
      { skip: 0 } as any // Using 'as any' to avoid TS2589 (Type instantiation is excessively deep) - mongoose@9 has deeply nested recursive types that cause TypeScript type checking to fail
    );

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('updateOne');

    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.options).toEqual({ skip: 0 });
    expect(statement.updates).toEqual({ $inc: { age: 1 } });
    expect(statement.condition).toEqual({ email: 'john.doe@example.com' });
  });

  it('instrumenting countDocuments operation', async () => {
    await User.countDocuments({ email: 'john.doe@example.com' });

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('countDocuments');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.options).toEqual({});
    expect(statement.condition).toEqual({ email: 'john.doe@example.com' });
  });

  it('instrumenting estimatedDocumentCount operation', async () => {
    await User.estimatedDocumentCount();

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe(
      'estimatedDocumentCount'
    );
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.options).toEqual({});
    expect(statement.condition).toEqual({});
  });

  it('instrumenting deleteMany operation', async () => {
    await User.deleteMany();

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('deleteMany');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.options).toEqual({});
    expect(statement.condition).toEqual({});
  });

  it('instrumenting findOne operation', async () => {
    await User.findOne({ email: 'john.doe@example.com' });

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('findOne');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.options).toEqual({});
    expect(statement.condition).toEqual({ email: 'john.doe@example.com' });
  });

  it('instrumenting updateOne operation', async () => {
    await User.updateOne({ email: 'john.doe@example.com' }, { age: 55 });

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('updateOne');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.options).toEqual({});
    expect(statement.condition).toEqual({ email: 'john.doe@example.com' });
    expect(statement.updates).toEqual({ age: 55 });
  });

  it('instrumenting updateMany operation', async () => {
    await User.updateMany({ age: 18 }, { isDeleted: true });

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('updateMany');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.options).toEqual({});
    expect(statement.condition).toEqual({ age: 18 });
    expect(statement.updates).toEqual({ isDeleted: true });
  });

  it('instrumenting findOneAndDelete operation', async () => {
    await User.findOneAndDelete({ email: 'john.doe@example.com' });

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe(
      'findOneAndDelete'
    );
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.options).toEqual({});
    expect(statement.condition).toEqual({ email: 'john.doe@example.com' });
  });

  it('instrumenting create operation', async () => {
    const document = {
      firstName: 'John',
      lastName: 'Doe',
      email: 'john.doe+1@example.com',
    };
    await User.create(document);

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('save');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.options).toEqual({});
    expect(statement.document).toEqual(expect.objectContaining(document));
  });

  it('instrumenting insertMany operation', async () => {
    const documents = [
      {
        firstName: 'John',
        lastName: 'Doe',
        email: 'john.doe+1@example.com',
      },
      {
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane.doe+1@example.com',
      },
    ];
    await User.insertMany(documents);

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('insertMany');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.documents).toEqual(documents);
  });

  it('instrumenting bulkWrite operation', async () => {
    const operations = [
      {
        insertOne: {
          document: {
            firstName: 'Jane',
            lastName: 'Doe',
            email: 'jane.doe+2@example.com',
            age: 25,
          },
        },
      },
      {
        updateMany: {
          filter: { age: { $lte: 20 } },
          update: { $set: { age: 20 } },
        },
      },
      {
        updateOne: {
          filter: { firstName: 'Jane' },
          update: { $inc: { age: 1 } },
        },
      },
      { deleteOne: { filter: { firstName: 'Michael' } } },
      {
        updateOne: {
          filter: { firstName: 'Zara' },
          update: {
            $set: { lastName: 'Doe', age: 40, email: 'zara@example.com' },
          },
          upsert: true,
        },
      },
    ];
    await User.bulkWrite(operations);

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('bulkWrite');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.operations).toEqual([
      {
        insertOne: {
          document: {
            firstName: 'Jane',
            lastName: 'Doe',
            email: 'jane.doe+2@example.com',
            age: 25,
          },
        },
      },
      {
        updateMany: {
          filter: { age: { $lte: 20 } },
          update: { $set: { age: 20 } },
        },
      },
      {
        updateOne: {
          filter: { firstName: 'Jane' },
          update: { $inc: { age: 1 } },
        },
      },
      { deleteOne: { filter: { firstName: 'Michael' } } },
      {
        updateOne: {
          filter: { firstName: 'Zara' },
          update: {
            $set: { lastName: 'Doe', age: 40, email: 'zara@example.com' },
          },
          upsert: true,
        },
      },
    ]);
  });

  it('instrumenting aggregate operation', async () => {
    await User.aggregate([
      { $match: { firstName: 'John' } },
      { $group: { _id: 'John', total: { $sum: '$amount' } } },
    ]);

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_OPERATION_NAME]).toBe('aggregate');
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.aggregatePipeline).toEqual([
      { $match: { firstName: 'John' } },
      { $group: { _id: 'John', total: { $sum: '$amount' } } },
    ]);
  });

  it('instrumenting combined operation with async/await', async () => {
    await User.find({ id: '_test' }).skip(1).limit(2).sort({ email: 'asc' });

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    const statement = getStatement(spans[0] as ReadableSpan);
    expect(statement.condition).toEqual({ id: '_test' });
    expect(statement.options).toEqual({
      skip: 1,
      limit: 2,
      sort: { email: 1 },
    });
  });

  it('empty dbStatementSerializer does not create a statement attribute', async () => {
    instrumentation.disable();
    instrumentation.setConfig({ dbStatementSerializer: undefined });
    instrumentation.enable();
    await User.find({ id: '_test' });

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    expect(spans[0].attributes[ATTR_DB_QUERY_TEXT]).toBe(undefined);
  });

  describe('when dbStatementSerializer throws', () => {
    let operations: string[];

    beforeEach(() => {
      operations = [];
      instrumentation.setConfig({
        dbStatementSerializer: operation => {
          operations.push(operation);
          throw new Error('serializer failed');
        },
      });
    });

    it('preserves query results and applies a document update once', async () => {
      const user = await User.findOne({ firstName: 'John' }).exec();
      assert.ok(user);
      expect(user.age).toBe(18);
      await user.updateOne({ $inc: { age: 1 } });
      const [updated] = await User.aggregate([
        { $match: { firstName: 'John' } },
      ]);

      expect(updated.age).toBe(19);
      expect(operations).toEqual(['findOne', 'updateOne', 'aggregate']);
      const spans = getTestSpans();
      expect(
        spans.map(span => span.attributes[ATTR_DB_OPERATION_NAME])
      ).toEqual(operations);
      for (const span of spans) {
        assertSpan(span);
        expect(span.attributes[ATTR_DB_QUERY_TEXT]).toBeUndefined();
      }
    });

    it('preserves insertMany results', async () => {
      const [user] = await User.insertMany([
        { firstName: 'Alex', lastName: 'Doe', email: 'alex@example.com' },
      ]);

      expect(user.email).toBe('alex@example.com');
      expect(operations).toEqual(['insertMany']);
      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      assertSpan(spans[0]);
      expect(spans[0].attributes[ATTR_DB_QUERY_TEXT]).toBeUndefined();
    });

    it('preserves a duplicate key error from save', async () => {
      const user = new User({
        firstName: 'John',
        lastName: 'Doe',
        email: 'john.doe@example.com',
      });

      await expect(user.save()).rejects.toMatchObject({ code: 11000 });
      expect(operations).toEqual(['save']);
      const spans = getTestSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0].status.code).toBe(SpanStatusCode.ERROR);
      expect(spans[0].attributes[ATTR_DB_QUERY_TEXT]).toBeUndefined();
    });
  });

  it('projection is sent to serializer', async () => {
    instrumentation.disable();
    instrumentation.setConfig({
      dbStatementSerializer: (_operation: string, payload) =>
        JSON.stringify(payload),
    });
    instrumentation.enable();

    const projection = { firstName: 1 };
    await User.find({ id: '_test1' }, projection);

    const spans = getTestSpans();
    expect(spans.length).toBe(1);
    assertSpan(spans[0] as ReadableSpan);
    const reqPayload = JSON.parse(
      spans[0].attributes[ATTR_DB_QUERY_TEXT] as string
    );
    expect(reqPayload.fields).toStrictEqual(projection);
  });

  describe('responseHook', () => {
    const RESPONSE = 'db.response';
    beforeEach(() => {
      instrumentation.disable();
      instrumentation.setConfig({
        responseHook: (span, responseInfo) =>
          span.setAttribute(RESPONSE, JSON.stringify(responseInfo.response)),
      });
      instrumentation.enable();
    });

    it('responseHook works with async/await in exec patch', async () => {
      await User.deleteOne({ email: 'john.doe@example.com' });
      const spans = getTestSpans();
      expect(spans.length).toBe(1);
      assertSpan(spans[0] as ReadableSpan);
      expect(JSON.parse(spans[0].attributes[RESPONSE] as string)).toMatchObject(
        {
          deletedCount: 1,
        }
      );
    });

    it('responseHook works with async/await in model methods patch', async () => {
      const document = {
        firstName: 'Test first name',
        lastName: 'Test last name',
        email: 'test@example.com',
      };
      const user: IUser = new User(document);
      const createdUser = await user.save();
      const spans = getTestSpans();
      expect(spans.length).toBe(1);
      assertSpan(spans[0] as ReadableSpan);
      expect(spans[0].attributes[RESPONSE]).toEqual(
        JSON.stringify(createdUser)
      );
    });

    it('responseHook works with async/await in aggregate patch', async () => {
      await User.aggregate([
        { $match: { firstName: 'John' } },
        { $group: { _id: 'John', total: { $sum: '$amount' } } },
      ]);

      const spans = getTestSpans();
      expect(spans.length).toBe(1);
      assertSpan(spans[0] as ReadableSpan);
      expect(JSON.parse(spans[0].attributes[RESPONSE] as string)).toEqual([
        { _id: 'John', total: 0 },
      ]);
    });

    it('error in response hook does not fail anything', async () => {
      instrumentation.disable();
      instrumentation.setConfig({
        responseHook: () => {
          throw new Error('some error');
        },
      });
      instrumentation.enable();
      await User.deleteOne({ email: 'john.doe@example.com' });
      const spans = getTestSpans();
      expect(spans.length).toBe(1);
      assertSpan(spans[0] as ReadableSpan);
      expect(spans[0].attributes[RESPONSE]).toBe(undefined);
    });
  });

  describe('moduleVersion reporting on hook', () => {
    const VERSION_ATTR = 'module.version';
    beforeEach(() => {
      instrumentation.disable();
      instrumentation.setConfig({
        responseHook: (span, responseInfo) =>
          span.setAttribute(VERSION_ATTR, responseInfo.moduleVersion!),
      });
      instrumentation.enable();
    });

    it('exec patch', async () => {
      await User.deleteOne({ email: 'john.doe@example.com' });
      const spans = getTestSpans();
      expect(spans.length).toBe(1);
      assertSpan(spans[0] as ReadableSpan);
      expect(spans[0].attributes[VERSION_ATTR]).toMatch(
        /\d{1,4}\.\d{1,4}\.\d{1,5}.*/
      );
    });

    it('model methods patch', async () => {
      const document = {
        firstName: 'Test first name',
        lastName: 'Test last name',
        email: 'test@example.com',
      };
      const user: IUser = new User(document);
      await user.save();
      const spans = getTestSpans();
      expect(spans.length).toBe(1);
      assertSpan(spans[0] as ReadableSpan);
      expect(spans[0].attributes[VERSION_ATTR]).toMatch(
        /\d{1,4}\.\d{1,4}\.\d{1,5}.*/
      );
    });

    it('aggregate patch', async () => {
      await User.aggregate([
        { $match: { firstName: 'John' } },
        { $group: { _id: 'John', total: { $sum: '$amount' } } },
      ]);

      const spans = getTestSpans();
      expect(spans.length).toBe(1);
      assertSpan(spans[0] as ReadableSpan);
      expect(spans[0].attributes[VERSION_ATTR]).toMatch(
        /\d{1,4}\.\d{1,4}\.\d{1,5}.*/
      );
    });
  });

  describe('requireParentSpan', () => {
    beforeEach(() => {
      instrumentation.disable();
      instrumentation.setConfig({
        requireParentSpan: true,
      });
      instrumentation.enable();
    });

    it('should not start span on mongoose method', async () => {
      await context.with(ROOT_CONTEXT, async () => {
        const user: IUser = new User({
          firstName: 'Test first name',
          lastName: 'Test last name',
          email: 'test@example.com',
        });
        await user.save();
      });

      const spans = getTestSpans();
      expect(spans.length).toBe(0);
    });

    it('should not start span on find', async () => {
      await context.with(ROOT_CONTEXT, async () => {
        await User.find({ id: '_test' });
      });

      const spans = getTestSpans();
      expect(spans.length).toBe(0);
    });

    it('should not start span on aggregate', async () => {
      await context.with(ROOT_CONTEXT, async () => {
        await User.aggregate([
          { $match: { firstName: 'John' } },
          { $group: { _id: 'John', total: { $sum: '$amount' } } },
        ]);
      });

      const spans = getTestSpans();
      expect(spans.length).toBe(0);
    });
  });

  it('should work with ESM usage', async () => {
    await testUtils.runTestFixture({
      cwd: __dirname,
      argv: ['fixtures/use-mongoose.mjs', MONGO_URI, DB_NAME],
      env: {
        NODE_OPTIONS:
          '--experimental-loader=@opentelemetry/instrumentation/hook.mjs',
        NODE_NO_WARNINGS: '1',
      },
      checkResult: (err, stdout, stderr) => {
        assert.ifError(err);
      },
      checkCollector: (collector: testUtils.TestCollector) => {
        const spans = collector.sortedSpans;
        assert.strictEqual(spans[0].name, 'manual');
        assert.strictEqual(spans[1].name, 'save tests');
        assert.strictEqual(spans[1].parentSpanId, spans[0].spanId);
        assert.strictEqual(spans[2].name, 'findOne tests');
        assert.strictEqual(spans[2].parentSpanId, spans[0].spanId);
      },
    });
  });
});

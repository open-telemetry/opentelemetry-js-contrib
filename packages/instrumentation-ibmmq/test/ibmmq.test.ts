/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { promisify } from 'util';
import {
  Context,
  SpanKind,
  SpanStatusCode,
  TextMapGetter,
  TextMapPropagator,
  TextMapSetter,
  context,
  propagation,
  trace,
} from '@opentelemetry/api';
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from '@opentelemetry/core';
import {
  getTestSpans,
  registerInstrumentationTesting,
} from '@opentelemetry/contrib-test-utils';
import { IbmMqInstrumentation } from '../src';
import {
  ATTR_ERROR_TYPE,
  ERROR_TYPE_VALUE_OTHER,
} from '@opentelemetry/semantic-conventions';
import {
  connectionMetaMap,
  errorType,
  invalidateOnReconnect,
} from '../src/utils';
import {
  ATTR_MESSAGING_DESTINATION_NAME,
  ATTR_IBM_MQ_BROWSE,
  ATTR_IBM_MQ_QUEUE_MANAGER_ID,
  ATTR_MESSAGING_OPERATION_NAME,
  ATTR_MESSAGING_OPERATION_TYPE,
  ATTR_MESSAGING_SYSTEM,
  MESSAGING_SYSTEM_VALUE_IBM_MQ,
} from '../src/semconv';
import { MQErrorLike } from '../src/internal-types';

const instrumentation = registerInstrumentationTesting(
  new IbmMqInstrumentation()
);

// The 48-byte space-padded field a real `MQINQ` returns; `inquireQueueManagerId`
// must trim it.
const FAKE_QMID = 'TESTQM_2026-08-31_09.07.16';
const FAKE_QMID_PADDED = FAKE_QMID.padEnd(48, ' ');

type TestSpan = ReturnType<typeof getTestSpans>[number];

/** An `MQError` as ibmmq builds it: `mqrcstr` is the reason code name. */
function mqError(mqrcstr: string, mqrc: number, verb: string): MQErrorLike {
  return Object.assign(new Error(`${verb}: MQRC = ${mqrcstr} [${mqrc}]`), {
    mqcc: 2,
    mqrc,
    mqrcstr,
    verb,
  });
}

/** The span is a child of, and links to, the producer's span context. */
function assertParentedAndLinked(
  span: TestSpan,
  traceId: string,
  spanId: string
) {
  assert.strictEqual(span.parentSpanContext?.traceId, traceId);
  assert.strictEqual(span.parentSpanContext?.spanId, spanId);
  assert.strictEqual(span.spanContext().traceId, traceId);
  assert.strictEqual(span.links.length, 1);
  assert.strictEqual(span.links[0].context.traceId, traceId);
  assert.strictEqual(span.links[0].context.spanId, spanId);
  assert.strictEqual(span.links[0].context.isRemote, true);
}

/**
 * Builds an RFH2 message body out of one or more "namevalue" folder
 * strings, in the same length-prefixed layout the fake `MQRFH2` above (and
 * the real `lib/mqstruc.js`) expects to walk. Standing in for a message
 * IBM's client formatted with `<usr><traceparent>...</traceparent></usr>`
 * inline in the body, because no message handle was created for it.
 */
function encodeRfh2Folders(folders: string[]): Buffer {
  const parts: Buffer[] = [];
  for (const folder of folders) {
    const body = Buffer.from(folder, 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32LE(body.length, 0);
    parts.push(len, body);
  }
  return Buffer.concat(parts);
}

/**
 * A hand-built stand-in for the `ibmmq` module. The real package is a native
 * N-API addon whose `postinstall` downloads the IBM MQ redistributable C
 * client, so it is never a dependency of this test suite (see the package
 * README) - every function below reproduces just enough of the real
 * behavior described in `lib/mqi.js` to drive `IbmMqInstrumentation`'s
 * patches, and every callback fires synchronously so no test needs `done()`.
 */
function createFakeMq() {
  let nextId = 0;
  let nextPutError: MQErrorLike | null = null;
  let nextGetError: MQErrorLike | null = null;
  let nextPutThrow: Error | null = null;
  let inqError: MQErrorLike | null = null;
  let inqCalls = 0;
  let capturedGetCb: ((...args: unknown[]) => void) | null = null;
  let qmidFromInq = FAKE_QMID_PADDED;

  class MQOD {
    ObjectName: string | null = '';
    ObjectType = 0;
    ResolvedQName: string | null = null;
    ResolvedQMgrName: string | null = null;
  }

  class MQAttr {
    constructor(
      public selector: number,
      public value?: unknown
    ) {}
  }

  class MQIMPO {
    Options = 0;
  }

  // Opaque, exactly as real MQPD is to this instrumentation - InqMp requires
  // one as an argument but we never read or set any of its fields.
  class MQPD {}

  // Message-handle -> property-name -> value, keyed by the bigint MsgHandle
  // an async Get delivery's GMO carries. Mirrors what a real MsgHandle
  // backs: the set of MQSETMP'd properties on one message.
  let nextMsgHandle = 0n;
  const msgHandleProperties = new Map<bigint, Record<string, string>>();

  const makeQueueManager = (name: string) => ({
    _hConn: ++nextId,
    _name: name,
    _inCB: false,
  });

  const fake = {
    MQC: {
      MQOO_INQUIRE: 0x2000,
      MQOT_Q_MGR: 6,
      MQCA_Q_MGR_IDENTIFIER: 2032,
      MQHM_NONE: 0,
      MQHM_UNUSABLE_HMSG: -1,
      // The real values (lib/mqidefs_darwin.js and friends).
      MQGMO_WAIT: 1,
      MQGMO_MSG_UNDER_CURSOR: 256,
      MQGMO_BROWSE_FIRST: 16,
      MQGMO_BROWSE_NEXT: 32,
      MQGMO_BROWSE_MSG_UNDER_CURSOR: 2048,
      MQGMO_BROWSE_HANDLE: 17825808,
      MQGMO_BROWSE_CO_OP: 18874384,
      MQIMPO_CONVERT_VALUE: 32,
      MQIMPO_INQ_FIRST: 0,
      MQRC_PROPERTY_NOT_AVAILABLE: 2471,
      // The real value (lib/mqidefs_darwin.js and friends); MQMD.Format is
      // compared against this to recognize an inline RFH2 body.
      MQFMT_RF_HEADER_2: 'MQHRF2',
    },
    MQOD,
    MQAttr,
    MQIMPO,
    MQPD,
    // Real shape (lib/mqstruc.js): `getHeader` parses the fixed part of the
    // RFH2 struct, `getAllProperties` walks the length-prefixed "namevalue"
    // folder strings that follow it. This fake keeps the same two-call
    // shape and the same length-prefixed layout, without the real fixed
    // header fields this instrumentation never reads.
    MQRFH2: {
      getHeader(buf: Buffer) {
        return { StrucLength: buf.length };
      },
      getAllProperties(hdr: { StrucLength: number }, buf: Buffer) {
        const props: string[] = [];
        let offset = 0;
        while (offset < hdr.StrucLength) {
          const len = buf.readUInt32LE(offset);
          offset += 4;
          props.push(buf.toString('utf8', offset, offset + len));
          offset += len;
        }
        return props;
      },
    },

    // Test-only seam: makes the *next* Put/PutSync call fail, to exercise
    // the reconnect-invalidation path without a real broken connection.
    __setNextPutError(err: MQErrorLike | null) {
      nextPutError = err;
    },
    // Test-only seam: makes the *next* Put throw before it calls back, as
    // `ibmmq` does on argument validation.
    __setNextPutThrow(err: Error | null) {
      nextPutThrow = err;
    },
    // Test-only seams: make every queue manager inquiry fail, and count them.
    __setInqError(err: MQErrorLike | null) {
      inqError = err;
    },
    __inqCalls() {
      return inqCalls;
    },
    // Test-only seam: the raw value the queue manager inquiry returns.
    __setQmidFromInq(value: string) {
      qmidFromInq = value;
    },
    // Test-only seam: makes the *next* GetSync call fail, e.g. with the
    // MQRC_NO_MSG_AVAILABLE timeout every polling consumer sees routinely.
    __setNextGetError(err: MQErrorLike | null) {
      nextGetError = err;
    },
    // Test-only seam: fires the callback `Get()` registered, standing in
    // for a real MQGET completion (message or error) on the async listener.
    __triggerGet(...args: unknown[]) {
      capturedGetCb?.(...args);
    },
    // Test-only seam: a GMO-shaped object carrying a fresh MsgHandle, with
    // the given message properties available to be found by InqMp, standing
    // in for what a real async Get delivery's GMO would carry after IBM's
    // client populated it from the wire.
    __createMessageHandle(props: Record<string, string> = {}) {
      nextMsgHandle += 1n;
      const msgHandle = nextMsgHandle;
      msgHandleProperties.set(msgHandle, props);
      return { MsgHandle: msgHandle, Options: 0 };
    },
    // `InqMp(jsQueueManager, jsHMsg, jsimpo, jspd, jsName, valueBuffer, cb)`
    // (lib/mqi.js): synchronous, callback-shaped exactly like the real one -
    // `(err, returnedName, value, propsLen, type)` - including the
    // MQRC_PROPERTY_NOT_AVAILABLE error a real broker returns for a message
    // property that was never set.
    InqMp(
      _hConn: unknown,
      hMsg: bigint,
      _impo: InstanceType<typeof MQIMPO>,
      _pd: InstanceType<typeof MQPD>,
      name: string,
      _valueBuffer: Buffer,
      cb: (
        err: MQErrorLike | null,
        returnedName?: string,
        value?: string,
        propsLen?: number,
        type?: number
      ) => void
    ) {
      const value = msgHandleProperties.get(hMsg)?.[name];
      if (value === undefined) {
        cb(
          Object.assign(new Error('MQRC_PROPERTY_NOT_AVAILABLE'), {
            mqcc: 2,
            mqrc: 2471,
            verb: 'MQINQMP',
          })
        );
        return;
      }
      cb(null, name, value, value.length, 0);
    },

    Conn(qMgrName: string, cb: (err: null, hConn: unknown) => void) {
      cb(null, makeQueueManager(qMgrName));
    },
    Connx(
      qMgrName: string,
      _cno: unknown,
      cb: (err: null, hConn: unknown) => void
    ) {
      cb(null, makeQueueManager(qMgrName));
    },
    ConnSync(qMgrName: string, cb?: (err: null, hConn: unknown) => void) {
      const hConn = makeQueueManager(qMgrName);
      if (cb) {
        cb(null, hConn);
        return undefined;
      }
      return hConn;
    },
    ConnxSync(
      qMgrName: string,
      _cno: unknown,
      cb?: (err: null, hConn: unknown) => void
    ) {
      const hConn = makeQueueManager(qMgrName);
      if (cb) {
        cb(null, hConn);
        return undefined;
      }
      return hConn;
    },

    // Alias TEST.ALIAS.Q resolves to DEV.QUEUE.1 on TESTQM, same as a real
    // `mq.Open` mutates `jsod` in place for an alias/clustered/dynamic-reply
    // queue.
    Open(
      hConn: unknown,
      jsod: InstanceType<typeof MQOD>,
      _options: number,
      cb: (err: null, hObj: unknown) => void
    ) {
      if (jsod.ObjectName === 'TEST.ALIAS.Q') {
        jsod.ResolvedQName = 'DEV.QUEUE.1';
        jsod.ResolvedQMgrName = 'TESTQM';
      }
      cb(null, {
        _hObj: ++nextId,
        _mqQueueManager: hConn,
        _name: jsod.ObjectName,
      });
    },
    OpenSync(
      hConn: unknown,
      jsod: InstanceType<typeof MQOD>,
      _options: number,
      cb?: (err: null, hObj: unknown) => void
    ) {
      if (jsod.ObjectName === 'TEST.ALIAS.Q') {
        jsod.ResolvedQName = 'DEV.QUEUE.1';
        jsod.ResolvedQMgrName = 'TESTQM';
      }
      const hObj = {
        _hObj: ++nextId,
        _mqQueueManager: hConn,
        _name: jsod.ObjectName,
      };
      if (cb) {
        cb(null, hObj);
        return undefined;
      }
      return hObj;
    },
    // Real `mq.Close` is asynchronous - it is not among the verbs that consult
    // `connInCB` to force themselves synchronous. A synchronous fake here is
    // what previously let the QMID-inquiry deferral bug pass the suite, so it
    // deliberately defers.
    Close(_hObj: unknown, _options: number, cb: (err: null) => void) {
      setImmediate(() => cb(null));
    },
    // `CloseSync` passes `async = false` unconditionally in lib/mqi.js.
    CloseSync(_hObj: unknown, _options: number, cb: (err: null) => void) {
      cb(null);
    },
    Inq(
      _hObj: unknown,
      selectors: InstanceType<typeof MQAttr>[],
      cb: (
        err: MQErrorLike | null,
        selectors: InstanceType<typeof MQAttr>[]
      ) => void
    ) {
      inqCalls++;
      if (inqError) {
        cb(inqError, selectors);
        return;
      }
      cb(
        null,
        selectors.map(sel =>
          sel.selector === 2032 ? new MQAttr(sel.selector, qmidFromInq) : sel
        )
      );
    },

    Put(
      jsObject: unknown,
      _jsmd: unknown,
      _jspmo: unknown,
      _buf: unknown,
      cb: (err: MQErrorLike | null) => void
    ) {
      if (nextPutThrow) {
        const thrown = nextPutThrow;
        nextPutThrow = null;
        throw thrown;
      }
      const err = nextPutError;
      nextPutError = null;
      cb(err);
    },
    PutSync(
      _jsObject: unknown,
      _jsmd: unknown,
      _jspmo: unknown,
      _buf: unknown,
      cb?: (err: MQErrorLike | null) => void
    ) {
      const err = nextPutError;
      nextPutError = null;
      if (cb) {
        cb(err);
        return undefined;
      }
      if (err) throw err;
      return undefined;
    },
    // Mirrors the same alias fixture as Open/OpenSync above: MQ only writes
    // ResolvedQName onto `jsod` as a side effect of the Put1 call itself, not
    // before it - callers must read it after this function runs.
    Put1(
      _hConn: unknown,
      jsod: InstanceType<typeof MQOD>,
      _jsmd: unknown,
      _jspmo: unknown,
      _buf: unknown,
      cb: (err: MQErrorLike | null) => void
    ) {
      if (jsod.ObjectName === 'TEST.ALIAS.Q') {
        jsod.ResolvedQName = 'DEV.QUEUE.1';
        jsod.ResolvedQMgrName = 'TESTQM';
      }
      const err = nextPutError;
      nextPutError = null;
      cb(err);
    },
    Put1Sync(
      _hConn: unknown,
      jsod: InstanceType<typeof MQOD>,
      _jsmd: unknown,
      _jspmo: unknown,
      _buf: unknown,
      cb?: (err: MQErrorLike | null) => void
    ) {
      if (jsod.ObjectName === 'TEST.ALIAS.Q') {
        jsod.ResolvedQName = 'DEV.QUEUE.1';
        jsod.ResolvedQMgrName = 'TESTQM';
      }
      const err = nextPutError;
      nextPutError = null;
      if (cb) {
        cb(err);
        return undefined;
      }
      if (err) throw err;
      return undefined;
    },
    GetSync(
      _jsObject: unknown,
      _jsmd: unknown,
      _jsgmo: unknown,
      _buf: unknown,
      cb?: (err: MQErrorLike | null, len?: number) => void
    ) {
      const err = nextGetError;
      nextGetError = null;
      if (cb) {
        cb(err, err ? undefined : 0);
        return undefined;
      }
      if (err) throw err;
      return 0;
    },
    Get(
      _jsObject: unknown,
      _jsmd: unknown,
      _jsgmo: unknown,
      cb: (...args: unknown[]) => void
    ) {
      // Real `Get` never calls back synchronously - delivery is driven by
      // `Ctl(hConn, MQOP_START)`; tests fire it manually via `__triggerGet`.
      capturedGetCb = cb;
    },
    GetDone() {
      /* not exercised by these tests */
    },
    Ctl(_hConn: unknown, _op: number, cb?: () => void) {
      cb?.();
    },
  };
  // As in lib/mqi.js: built once, when the module loads, from the verbs above.
  return Object.assign(fake, {
    ConnPromise: promisify(fake.Conn),
    ConnxPromise: promisify(fake.Connx),
    OpenPromise: promisify(fake.Open),
    PutPromise: promisify(fake.Put),
    Put1Promise: promisify(fake.Put1),
  });
}

describe('ibmmq instrumentation', () => {
  let mq: any;

  beforeEach(() => {
    mq = createFakeMq();
    // Bypasses `require-in-the-middle` entirely - this package deliberately
    // never depends on the real `ibmmq` native addon (see README), so tests
    // drive the patched module exports directly instead of requiring it.
    (instrumentation as any).patch(mq);
  });

  it('does not stamp a QMID by default', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.PutSync(hObj, {}, {}, Buffer.from('hi'));

    const spans = getTestSpans();
    assert.strictEqual(spans.length, 1);
    const [span] = spans;
    assert.strictEqual(span.name, 'send TEST.QUEUE');
    assert.strictEqual(span.kind, SpanKind.PRODUCER);
    assert.strictEqual(
      span.attributes[ATTR_MESSAGING_SYSTEM],
      MESSAGING_SYSTEM_VALUE_IBM_MQ
    );
    assert.strictEqual(
      span.attributes[ATTR_MESSAGING_DESTINATION_NAME],
      'TEST.QUEUE'
    );
    assert.strictEqual(span.attributes[ATTR_MESSAGING_OPERATION_NAME], 'send');
    assert.strictEqual(
      span.attributes[ATTR_IBM_MQ_QUEUE_MANAGER_ID],
      undefined
    );
  });

  it('prefers the queue name MQ resolved at Open over the requested name', () => {
    const hConn = mq.ConnSync('TESTQM');

    // Alias TEST.ALIAS.Q resolves to DEV.QUEUE.1. `Open` mutates `od` in
    // place, same as a real `mq.Open`.
    const od = new mq.MQOD();
    od.ObjectName = 'TEST.ALIAS.Q';
    const aliasObj = mq.OpenSync(hConn, od, 0);
    mq.PutSync(aliasObj, {}, {}, Buffer.from('hi'));

    // An MQObject never opened through the Open/OpenSync patch (e.g. built
    // directly by other test/application code) has no resolved-name entry
    // and must fall back to `_name`.
    const plainObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
    mq.PutSync(plainObj, {}, {}, Buffer.from('hi'));

    const [aliasSpan, plainSpan] = getTestSpans();
    assert.strictEqual(
      aliasSpan.attributes[ATTR_MESSAGING_DESTINATION_NAME],
      'DEV.QUEUE.1'
    );
    assert.strictEqual(
      plainSpan.attributes[ATTR_MESSAGING_DESTINATION_NAME],
      'TEST.QUEUE'
    );
  });

  it('prefers the queue name MQ resolved during the Put1/Put1Sync call itself over the requested name', () => {
    const hConn = mq.ConnSync('TESTQM');

    // Unlike Open, MQ only writes ResolvedQName onto the MQOD as a side
    // effect of Put1 completing - the span must reflect that post-call value,
    // not whatever ResolvedQName held (nothing) when the span was opened.
    const put1Od = new mq.MQOD();
    put1Od.ObjectName = 'TEST.ALIAS.Q';
    mq.Put1(hConn, put1Od, {}, {}, Buffer.from('hi'), () => {});

    const put1SyncOd = new mq.MQOD();
    put1SyncOd.ObjectName = 'TEST.ALIAS.Q';
    mq.Put1Sync(hConn, put1SyncOd, {}, {}, Buffer.from('hi'));

    const [put1Span, put1SyncSpan] = getTestSpans();
    assert.strictEqual(put1Span.name, 'send DEV.QUEUE.1');
    assert.strictEqual(
      put1Span.attributes[ATTR_MESSAGING_DESTINATION_NAME],
      'DEV.QUEUE.1'
    );
    assert.strictEqual(put1SyncSpan.name, 'send DEV.QUEUE.1');
    assert.strictEqual(
      put1SyncSpan.attributes[ATTR_MESSAGING_DESTINATION_NAME],
      'DEV.QUEUE.1'
    );
  });

  it('stamps the QMID cached at connect time when enabled', () => {
    instrumentation.setConfig({ emitQueueManagerId: true });

    const hConn = mq.ConnSync('TESTQM');
    // This fake resolves the inquiry synchronously; a real broker never
    // does (MQINQ is a network round trip), but the cache contract is the
    // same either way.
    assert.strictEqual(connectionMetaMap.get(hConn)?.qmid, FAKE_QMID);

    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
    mq.PutSync(hObj, {}, {}, Buffer.from('hi'));

    const [span] = getTestSpans();
    assert.strictEqual(
      span.attributes[ATTR_IBM_MQ_QUEUE_MANAGER_ID],
      FAKE_QMID
    );
  });

  it('has the QMID cached before the connect callback runs its first operation', done => {
    instrumentation.setConfig({ emitQueueManagerId: true });

    // The live failure shape: a short-lived app that connects and immediately
    // publishes. The inquiry must complete in the connect callback's own tick,
    // or the very first span silently loses the join key.
    mq.Connx('TESTQM', {}, (err: unknown, hConn: any) => {
      assert.ifError(err);
      assert.strictEqual(connectionMetaMap.get(hConn)?.qmid, FAKE_QMID);

      const od = new mq.MQOD();
      od.ObjectName = 'TEST.QUEUE';
      mq.Put1(hConn, od, {}, {}, Buffer.from('immediate'), (perr: unknown) => {
        assert.ifError(perr);

        const [span] = getTestSpans();
        assert.strictEqual(
          span.attributes[ATTR_IBM_MQ_QUEUE_MANAGER_ID],
          FAKE_QMID
        );
        done();
      });
    });
  });

  it('stamps a span for both mq.Put(...) and destructured Put(...) call styles', done => {
    instrumentation.setConfig({ emitQueueManagerId: true });

    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.Put(hObj, {}, {}, Buffer.from('a'), (err: unknown) => {
      assert.ifError(err);

      const { Put } = mq;
      Put(hObj, {}, {}, Buffer.from('b'), (err2: unknown) => {
        assert.ifError(err2);

        const spans = getTestSpans();
        assert.strictEqual(spans.length, 2);
        for (const span of spans) {
          assert.strictEqual(span.name, 'send TEST.QUEUE');
          assert.strictEqual(span.kind, SpanKind.PRODUCER);
          assert.strictEqual(
            span.attributes[ATTR_IBM_MQ_QUEUE_MANAGER_ID],
            FAKE_QMID
          );
        }
        done();
      });
    });
  });

  it('drops the cached QMID and marks the span on a reconnect-shaped MQError', () => {
    instrumentation.setConfig({ emitQueueManagerId: true });

    const hConn = mq.ConnSync('TESTQM');
    assert.strictEqual(connectionMetaMap.get(hConn)?.qmid, FAKE_QMID);

    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
    const reconnectErr: MQErrorLike = Object.assign(
      new Error('MQRC_RECONNECTED'),
      { mqcc: 1, mqrc: 2545, verb: 'MQPUT' }
    );
    mq.__setNextPutError(reconnectErr);

    mq.PutSync(hObj, {}, {}, Buffer.from('x'), (err: unknown) => {
      assert.strictEqual(err, reconnectErr);
    });

    assert.strictEqual(connectionMetaMap.has(hConn), false);

    const [failedSpan] = getTestSpans();
    assert.strictEqual(failedSpan.status.code, SpanStatusCode.ERROR);

    // Per `ensureQueueManagerId`'s contract, the operation that finds the
    // cache empty re-fires the inquiry but reports no QMID on its own span;
    // the next operation on the same connection finds it cached again.
    mq.PutSync(hObj, {}, {}, Buffer.from('y'));
    const [, retrySpan] = getTestSpans();
    assert.strictEqual(
      retrySpan.attributes[ATTR_IBM_MQ_QUEUE_MANAGER_ID],
      undefined
    );

    mq.PutSync(hObj, {}, {}, Buffer.from('z'));
    const [, , recachedSpan] = getTestSpans();
    assert.strictEqual(
      recachedSpan.attributes[ATTR_IBM_MQ_QUEUE_MANAGER_ID],
      FAKE_QMID
    );
  });

  it('leaves the span UNSET for MQRC_NO_MSG_AVAILABLE but ERROR for a real failure, on GetSync', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    const noMsgAvailable: MQErrorLike = Object.assign(
      new Error('MQRC_NO_MSG_AVAILABLE'),
      { mqcc: 2, mqrc: 2033, verb: 'MQGET' }
    );
    mq.__setNextGetError(noMsgAvailable);
    mq.GetSync(hObj, {}, {}, Buffer.alloc(0), (err: unknown) => {
      assert.strictEqual(err, noMsgAvailable);
    });

    const [timeoutSpan] = getTestSpans();
    assert.strictEqual(timeoutSpan.status.code, SpanStatusCode.UNSET);
    assert.strictEqual(timeoutSpan.events.length, 0);

    const truncated: MQErrorLike = Object.assign(
      new Error('MQRC_TRUNCATED_MSG_FAILED'),
      { mqcc: 2, mqrc: 2080, verb: 'MQGET' }
    );
    mq.__setNextGetError(truncated);
    mq.GetSync(hObj, {}, {}, Buffer.alloc(0), (err: unknown) => {
      assert.strictEqual(err, truncated);
    });

    const [, realFailureSpan] = getTestSpans();
    assert.strictEqual(realFailureSpan.status.code, SpanStatusCode.ERROR);
  });

  it('applies the same MQRC_NO_MSG_AVAILABLE/real-failure distinction on the async Get callback', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.Get(hObj, {}, {}, () => {
      /* app's async delivery callback; not asserted on here */
    });

    const noMsgAvailable: MQErrorLike = Object.assign(
      new Error('MQRC_NO_MSG_AVAILABLE'),
      { mqcc: 2, mqrc: 2033, verb: 'MQGET' }
    );
    mq.__triggerGet(noMsgAvailable, undefined);

    const [timeoutSpan] = getTestSpans();
    assert.strictEqual(timeoutSpan.status.code, SpanStatusCode.UNSET);
    assert.strictEqual(timeoutSpan.events.length, 0);

    const connectionBroken: MQErrorLike = Object.assign(
      new Error('MQRC_CONNECTION_BROKEN'),
      { mqcc: 2, mqrc: 2009, verb: 'MQGET' }
    );
    mq.__triggerGet(connectionBroken, undefined);

    const [, realFailureSpan] = getTestSpans();
    assert.strictEqual(realFailureSpan.status.code, SpanStatusCode.ERROR);
  });

  it('exposes invalidateOnReconnect as a standalone unit for non-reconnect errors', () => {
    const hConn = mq.ConnSync('TESTQM');
    connectionMetaMap.set(hConn, { qmid: FAKE_QMID });

    const notAuthorized: MQErrorLike = Object.assign(
      new Error('MQRC_NOT_AUTHORIZED'),
      { mqcc: 2, mqrc: 2035, verb: 'MQPUT' }
    );
    invalidateOnReconnect(hConn, notAuthorized);
    assert.strictEqual(connectionMetaMap.get(hConn)?.qmid, FAKE_QMID);

    const connectionBroken: MQErrorLike = Object.assign(
      new Error('MQRC_CONNECTION_BROKEN'),
      { mqcc: 2, mqrc: 2009, verb: 'MQPUT' }
    );
    invalidateOnReconnect(hConn, connectionBroken);
    assert.strictEqual(connectionMetaMap.has(hConn), false);
  });

  it('parents and links the async process span on the traceparent carried by the message handle', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.Get(hObj, {}, {}, () => {
      /* app's async delivery callback; not asserted on here */
    });

    // IBM's own mqiotel.js hook runs one line before our wrapped callback,
    // so it can only link whichever span is active then, never the process
    // span - `messageParentContext` reads the same property off the same
    // MsgHandle instead, and it becomes both the parent and a link.
    const traceId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const spanId = 'bbbbbbbbbbbbbbbb';
    const gmo = mq.__createMessageHandle({
      traceparent: `00-${traceId}-${spanId}-01`,
    });

    mq.__triggerGet(null, hObj, gmo, {}, Buffer.alloc(0), hConn);

    const [span] = getTestSpans();
    assert.strictEqual(span.name, 'process TEST.QUEUE');
    assertParentedAndLinked(span, traceId, spanId);
  });

  it('parents and links the async process span on a traceparent carried inline in an RFH2 body when no message handle was created', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.Get(hObj, {}, {}, () => {
      /* app's async delivery callback; not asserted on here */
    });

    // The common default case per mqiotel.js's getTraceBefore: the app did
    // not ask for MQGMO_NO_PROPERTIES (or PROPCTL NONE), so IBM never
    // created a message handle for this delivery at all - MsgHandle comes
    // back as MQHM_NONE, and the properties travel inline in the RFH2 body
    // instead, in a <usr> folder.
    const traceId = 'cccccccccccccccccccccccccccccccc';
    const spanId = 'dddddddddddddddd';
    const gmo = { MsgHandle: BigInt(mq.MQC.MQHM_NONE), Options: 0 };
    const md = { Format: mq.MQC.MQFMT_RF_HEADER_2 };
    const buf = encodeRfh2Folders([
      `<usr><traceparent>00-${traceId}-${spanId}-01</traceparent></usr>`,
    ]);

    mq.__triggerGet(null, hObj, gmo, md, buf, hConn);

    const [span] = getTestSpans();
    assert.strictEqual(span.name, 'process TEST.QUEUE');
    assertParentedAndLinked(span, traceId, spanId);
  });

  it('leaves the async process span rootless on a non-RFH2 format with no message handle, without throwing', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.Get(hObj, {}, {}, () => {
      /* app's async delivery callback; not asserted on here */
    });

    const gmo = { MsgHandle: BigInt(mq.MQC.MQHM_NONE), Options: 0 };
    const md = { Format: 'MQSTR' };
    const buf = Buffer.from('plain text body, not RFH2');

    assert.doesNotThrow(() => {
      mq.__triggerGet(null, hObj, gmo, md, buf, hConn);
    });

    const [span] = getTestSpans();
    assert.strictEqual(span.name, 'process TEST.QUEUE');
    assert.strictEqual(span.parentSpanContext, undefined);
    assert.deepStrictEqual(span.links, []);
  });

  it('leaves the async process span rootless on a malformed RFH2 buffer, without throwing', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.Get(hObj, {}, {}, () => {
      /* app's async delivery callback; not asserted on here */
    });

    const gmo = { MsgHandle: BigInt(mq.MQC.MQHM_NONE), Options: 0 };
    const md = { Format: mq.MQC.MQFMT_RF_HEADER_2 };
    // Too short to even hold one length-prefixed folder's 4-byte length -
    // the fake's (and the real parser's) length read runs past the end of
    // the buffer, the same shape of failure a corrupted or truncated RFH2
    // body would produce against the real `MQRFH2.getAllProperties`.
    const buf = Buffer.alloc(2);

    assert.doesNotThrow(() => {
      mq.__triggerGet(null, hObj, gmo, md, buf, hConn);
    });

    const [span] = getTestSpans();
    assert.strictEqual(span.name, 'process TEST.QUEUE');
    assert.strictEqual(span.parentSpanContext, undefined);
    assert.deepStrictEqual(span.links, []);
  });

  it('leaves the async process span rootless when the message carries no traceparent, ignoring any ambient span', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.Get(hObj, {}, {}, () => {
      /* app's async delivery callback; not asserted on here */
    });

    // A message with no properties at all - the ordinary case for a message
    // whose producer never propagated a context.
    const gmo = mq.__createMessageHandle();

    // Whatever is ambient when the listener fires must be ignored: inheriting
    // it is exactly what produced the unbounded receive-span chain fixed
    // alongside this (see the GetSync caller-context test below).
    const ambientSpan = trace.getTracer('test-ambient').startSpan('ambient');
    context.with(trace.setSpan(context.active(), ambientSpan), () => {
      mq.__triggerGet(null, hObj, gmo, {}, Buffer.alloc(0), hConn);
    });
    ambientSpan.end();

    const processSpan = getTestSpans().find(
      span => span.name === 'process TEST.QUEUE'
    );
    assert.ok(processSpan);
    assert.strictEqual(processSpan!.parentSpanContext, undefined);
    assert.deepStrictEqual(processSpan!.links, []);
    assert.notStrictEqual(
      processSpan!.spanContext().traceId,
      ambientSpan.spanContext().traceId
    );
  });

  it('carries the tracestate of the message into the parent and the link of the async process span', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.Get(hObj, {}, {}, () => {
      /* app's async delivery callback; not asserted on here */
    });

    const traceId = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
    const spanId = 'ffffffffffffffff';
    const gmo = mq.__createMessageHandle({
      traceparent: `00-${traceId}-${spanId}-01`,
      tracestate: 'vendor=value',
    });

    mq.__triggerGet(null, hObj, gmo, {}, Buffer.alloc(0), hConn);

    const [span] = getTestSpans();
    assertParentedAndLinked(span, traceId, spanId);
    assert.strictEqual(
      span.parentSpanContext?.traceState?.serialize(),
      'vendor=value'
    );
    assert.strictEqual(
      span.links[0].context.traceState?.serialize(),
      'vendor=value'
    );
  });

  describe('when the global propagator is not the W3C one', () => {
    // `ibmmq` always writes W3C trace context, so the message must be read as
    // W3C whatever the application registered globally.
    class RecordingPropagator implements TextMapPropagator {
      extractCalls = 0;
      inject(_ctx: Context, _carrier: unknown, _setter: TextMapSetter) {}
      extract(ctx: Context, _carrier: unknown, _getter: TextMapGetter) {
        this.extractCalls++;
        return ctx;
      }
      fields() {
        return [];
      }
    }

    const recording = new RecordingPropagator();

    beforeEach(() => {
      recording.extractCalls = 0;
      propagation.disable();
      propagation.setGlobalPropagator(recording);
    });

    afterEach(() => {
      propagation.disable();
      propagation.setGlobalPropagator(
        new CompositePropagator({
          propagators: [
            new W3CTraceContextPropagator(),
            new W3CBaggagePropagator(),
          ],
        })
      );
    });

    it('still parents and links the async process span, without consulting it', () => {
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

      mq.Get(hObj, {}, {}, () => {
        /* app's async delivery callback; not asserted on here */
      });

      const traceId = '11111111111111111111111111111111';
      const spanId = '2222222222222222';
      const gmo = mq.__createMessageHandle({
        traceparent: `00-${traceId}-${spanId}-01`,
      });

      mq.__triggerGet(null, hObj, gmo, {}, Buffer.alloc(0), hConn);

      const [span] = getTestSpans();
      assertParentedAndLinked(span, traceId, spanId);
      assert.strictEqual(recording.extractCalls, 0);
    });
  });

  it('cannot parent or link the async process span once ibmmq has stripped the RFH2 header (OtelOpts.RemoveRFH2)', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.Get(hObj, {}, {}, () => {
      /* app's async delivery callback; not asserted on here */
    });

    // With OtelOpts.RemoveRFH2, ibmmq reads the traceparent out of the RFH2
    // header itself, then hands the callback the bare payload and the MQMD
    // `Format` of the payload (not MQFMT_RF_HEADER_2): nothing is left to read.
    const gmo = { MsgHandle: BigInt(mq.MQC.MQHM_NONE), Options: 0 };
    const md = { Format: 'MQSTR' };
    const buf = Buffer.from('payload after the RFH2 header was removed');

    mq.__triggerGet(null, hObj, gmo, md, buf, hConn);

    const [span] = getTestSpans();
    assert.strictEqual(span.name, 'process TEST.QUEUE');
    assert.strictEqual(span.parentSpanContext, undefined);
    assert.deepStrictEqual(span.links, []);
  });

  it("runs the GetSync application callback in the caller's context, not the receive span's", () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    const callerSpan = trace.getTracer('test-caller').startSpan('caller');
    let spanSeenByCallback: ReturnType<typeof trace.getSpan>;

    context.with(trace.setSpan(context.active(), callerSpan), () => {
      mq.GetSync(hObj, {}, {}, Buffer.alloc(0), () => {
        spanSeenByCallback = trace.getSpan(context.active());
      });
    });
    callerSpan.end();

    // Not the receive span - binding the app's callback to `context.active()`
    // at the point `callAndEndSpan` runs (inside our own
    // `context.with(trace.setSpan(...), ...)`) is what previously leaked our
    // span into anything the app schedules from its callback, e.g. a
    // `setImmediate` poll loop, chaining the next span onto this one.
    assert.strictEqual(spanSeenByCallback, callerSpan);
  });

  it('removes only the trailing padding of the QMID and keeps the rest as returned', () => {
    instrumentation.setConfig({ emitQueueManagerId: true });
    // Opaque: no leading or inner characters are touched, whatever the format.
    mq.__setQmidFromInq(' QM 1/opaque-id'.padEnd(48, ' '));

    const hConn = mq.ConnSync('TESTQM');
    assert.strictEqual(connectionMetaMap.get(hConn)?.qmid, ' QM 1/opaque-id');
  });

  it('emits the messaging attributes of the semantic conventions on send, receive and process spans', () => {
    const hConn = mq.ConnSync('TESTQM');
    const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

    mq.PutSync(hObj, {}, {}, Buffer.from('hi'));
    mq.GetSync(hObj, {}, {}, Buffer.alloc(0));
    mq.Get(hObj, {}, {}, () => {});
    mq.__triggerGet(null, hObj, { Options: 0 }, {}, Buffer.alloc(0), hConn);

    const [send, receive, process] = getTestSpans();
    for (const [span, name, kind, operation] of [
      [send, 'send TEST.QUEUE', SpanKind.PRODUCER, 'send'],
      [receive, 'receive TEST.QUEUE', SpanKind.CLIENT, 'receive'],
      [process, 'process TEST.QUEUE', SpanKind.CONSUMER, 'process'],
    ] as const) {
      assert.strictEqual(span.name, name);
      assert.strictEqual(span.kind, kind);
      assert.strictEqual(span.attributes[ATTR_MESSAGING_SYSTEM], 'ibm.mq');
      assert.strictEqual(
        span.attributes[ATTR_MESSAGING_DESTINATION_NAME],
        'TEST.QUEUE'
      );
      assert.strictEqual(
        span.attributes[ATTR_MESSAGING_OPERATION_NAME],
        operation
      );
      assert.strictEqual(
        span.attributes[ATTR_MESSAGING_OPERATION_TYPE],
        operation
      );
      assert.strictEqual(span.attributes[ATTR_ERROR_TYPE], undefined);
      assert.strictEqual(span.attributes[ATTR_IBM_MQ_BROWSE], undefined);
    }
  });

  describe('ibm.mq.browse', () => {
    const getSyncAttributes = (options: number | number[]) => {
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
      mq.GetSync(hObj, {}, { Options: options }, Buffer.alloc(0));
      return getTestSpans().at(-1)!.attributes;
    };

    it('is true on a receive that uses a browse option', () => {
      for (const option of [
        mq.MQC.MQGMO_BROWSE_FIRST,
        mq.MQC.MQGMO_BROWSE_NEXT,
        mq.MQC.MQGMO_BROWSE_MSG_UNDER_CURSOR,
        // Handle and co-operative browse include the BROWSE_FIRST bit.
        mq.MQC.MQGMO_BROWSE_HANDLE,
        mq.MQC.MQGMO_BROWSE_CO_OP,
        mq.MQC.MQGMO_WAIT | mq.MQC.MQGMO_BROWSE_NEXT,
      ]) {
        assert.strictEqual(getSyncAttributes(option)[ATTR_IBM_MQ_BROWSE], true);
      }
    });

    it('is true when the options are an array of flags, which ibmmq ORs together', () => {
      assert.strictEqual(
        getSyncAttributes([mq.MQC.MQGMO_WAIT, mq.MQC.MQGMO_BROWSE_FIRST])[
          ATTR_IBM_MQ_BROWSE
        ],
        true
      );
      assert.strictEqual(
        getSyncAttributes([mq.MQC.MQGMO_WAIT])[ATTR_IBM_MQ_BROWSE],
        undefined
      );
    });

    it('is not set on a destructive receive, even one using MQGMO_MSG_UNDER_CURSOR', () => {
      assert.strictEqual(
        getSyncAttributes(mq.MQC.MQGMO_WAIT | mq.MQC.MQGMO_MSG_UNDER_CURSOR)[
          ATTR_IBM_MQ_BROWSE
        ],
        undefined
      );
    });

    it('is not set on a receive without a GMO', () => {
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
      mq.GetSync(hObj, {}, undefined, Buffer.alloc(0));
      assert.strictEqual(
        getTestSpans()[0].attributes[ATTR_IBM_MQ_BROWSE],
        undefined
      );
    });
  });

  describe('promise exports', () => {
    // `ibmmq` builds these with util.promisify when it loads, so they keep the
    // unwrapped verbs unless the instrumentation rebuilds them.
    it('creates a send span for PutPromise, with the queue name resolved by OpenPromise', async () => {
      const hConn = await mq.ConnPromise('TESTQM');
      const od = new mq.MQOD();
      od.ObjectName = 'TEST.ALIAS.Q';
      const hObj = await mq.OpenPromise(hConn, od, 0);

      await mq.PutPromise(hObj, {}, {}, Buffer.from('hi'));

      const [span] = getTestSpans();
      assert.strictEqual(span.name, 'send DEV.QUEUE.1');
      assert.strictEqual(span.kind, SpanKind.PRODUCER);
    });

    it('ends the PutPromise span with the error when the put fails', async () => {
      const hConn = await mq.ConnPromise('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
      mq.__setNextPutError(mqError('MQRC_Q_FULL', 2053, 'PUT'));

      await assert.rejects(mq.PutPromise(hObj, {}, {}, Buffer.from('x')));

      const [span] = getTestSpans();
      assert.strictEqual(span.attributes[ATTR_ERROR_TYPE], 'MQRC_Q_FULL');
      assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
    });

    it('creates a send span for Put1Promise', async () => {
      const hConn = await mq.ConnxPromise('TESTQM', {});
      const od = new mq.MQOD();
      od.ObjectName = 'TEST.QUEUE';

      await mq.Put1Promise(hConn, od, {}, {}, Buffer.from('hi'));

      const [span] = getTestSpans();
      assert.strictEqual(span.name, 'send TEST.QUEUE');
    });

    it('stops creating spans for them after unpatch', async () => {
      const hConn = await mq.ConnPromise('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
      (instrumentation as any).unpatch(mq);

      await mq.PutPromise(hObj, {}, {}, Buffer.from('hi'));

      assert.strictEqual(getTestSpans().length, 0);
    });
  });

  describe('a verb that throws before it calls back', () => {
    it('ends the span with the error and rethrows', () => {
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
      const thrown = new TypeError('Parameter must be of type MQMD');
      mq.__setNextPutThrow(thrown);

      assert.throws(
        () => mq.Put(hObj, {}, {}, Buffer.from('x'), () => {}),
        thrown
      );

      const [span] = getTestSpans();
      assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
      assert.strictEqual(span.attributes[ATTR_ERROR_TYPE], 'TypeError');
    });

    it('does not end the span twice when the callback ran and then threw', () => {
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

      assert.throws(
        () =>
          mq.Put(hObj, {}, {}, Buffer.from('x'), () => {
            throw new Error('application callback failed');
          }),
        /application callback failed/
      );

      const spans = getTestSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].status.code, SpanStatusCode.UNSET);
    });
  });

  describe('a failed queue manager inquiry', () => {
    it('is not repeated for every operation on the connection', () => {
      instrumentation.setConfig({ emitQueueManagerId: true });
      mq.__setInqError(mqError('MQRC_NOT_AUTHORIZED', 2035, 'MQINQ'));
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

      for (let i = 0; i < 3; i++) {
        mq.PutSync(hObj, {}, {}, Buffer.from('x'));
      }

      assert.strictEqual(mq.__inqCalls(), 1);
      for (const span of getTestSpans()) {
        assert.strictEqual(
          span.attributes[ATTR_IBM_MQ_QUEUE_MANAGER_ID],
          undefined
        );
      }
    });

    it('is attempted again on a new connection', () => {
      instrumentation.setConfig({ emitQueueManagerId: true });
      mq.__setInqError(mqError('MQRC_NOT_AUTHORIZED', 2035, 'MQINQ'));

      mq.ConnSync('TESTQM');
      mq.ConnSync('TESTQM');

      assert.strictEqual(mq.__inqCalls(), 2);
    });
  });

  describe('error.type', () => {
    it('is the reason code name on a failed send, with the error status', () => {
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
      mq.__setNextPutError(mqError('MQRC_Q_FULL', 2053, 'PUT'));

      assert.throws(() => mq.PutSync(hObj, {}, {}, Buffer.from('x')));

      const [span] = getTestSpans();
      assert.strictEqual(span.attributes[ATTR_ERROR_TYPE], 'MQRC_Q_FULL');
      assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
    });

    it('is the reason code name on a failed receive and a failed async delivery', () => {
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };

      mq.__setNextGetError(mqError('MQRC_NOT_AUTHORIZED', 2035, 'GET'));
      assert.throws(() => mq.GetSync(hObj, {}, {}, Buffer.alloc(0)));

      mq.Get(hObj, {}, {}, () => {});
      mq.__triggerGet(mqError('MQRC_CONNECTION_BROKEN', 2009, 'GET'), hObj);

      const [receive, process] = getTestSpans();
      assert.strictEqual(
        receive.attributes[ATTR_ERROR_TYPE],
        'MQRC_NOT_AUTHORIZED'
      );
      assert.strictEqual(process.name, 'process TEST.QUEUE');
      assert.strictEqual(
        process.attributes[ATTR_ERROR_TYPE],
        'MQRC_CONNECTION_BROKEN'
      );
    });

    it('is not set for MQRC_NO_MSG_AVAILABLE, which is not a failure', () => {
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
      mq.__setNextGetError(mqError('MQRC_NO_MSG_AVAILABLE', 2033, 'GET'));

      assert.throws(() => mq.GetSync(hObj, {}, {}, Buffer.alloc(0)));

      const [span] = getTestSpans();
      assert.strictEqual(span.attributes[ATTR_ERROR_TYPE], undefined);
      assert.strictEqual(span.status.code, SpanStatusCode.UNSET);
    });

    it('is the error class name when the application callback of a process span throws', () => {
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
      mq.Get(hObj, {}, {}, () => {
        throw new TypeError('boom');
      });

      assert.throws(
        () =>
          mq.__triggerGet(
            null,
            hObj,
            { Options: 0 },
            {},
            Buffer.alloc(0),
            hConn
          ),
        TypeError
      );

      const [span] = getTestSpans();
      assert.strictEqual(span.attributes[ATTR_ERROR_TYPE], 'TypeError');
      assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
    });

    it('keeps the queue name when ibmmq fails to register the Get listener (hObj is 0)', () => {
      const hConn = mq.ConnSync('TESTQM');
      const hObj = { _mqQueueManager: hConn, _name: 'TEST.QUEUE' };
      mq.Get(hObj, {}, {}, () => {});

      mq.__triggerGet(mqError('MQRC_HCONN_ERROR', 2018, 'GET[async]'), 0);

      const [span] = getTestSpans();
      assert.strictEqual(span.name, 'process TEST.QUEUE');
      assert.strictEqual(span.attributes[ATTR_ERROR_TYPE], 'MQRC_HCONN_ERROR');
    });

    it('falls back to the class name, then to _OTHER', () => {
      // A reason code ibmmq has no name for.
      assert.strictEqual(errorType(mqError('Unknown', 9999, 'PUT')), 'Error');
      assert.strictEqual(errorType(new RangeError('x')), 'RangeError');
      assert.strictEqual(errorType('a string'), ERROR_TYPE_VALUE_OTHER);
      assert.strictEqual(errorType(undefined), ERROR_TYPE_VALUE_OTHER);
    });
  });
});

/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as diagch from 'diagnostics_channel';
import { performance } from 'perf_hooks';
import { URL } from 'url';

import {
  InstrumentationBase,
  readDeclarativeConfig,
  safeExecuteInTheMiddle,
} from '@opentelemetry/instrumentation';
import type { ConfigProvider } from '@opentelemetry/api-config';
import {
  Attributes,
  context,
  Histogram,
  INVALID_SPAN_CONTEXT,
  propagation,
  Span,
  SpanKind,
  SpanStatusCode,
  trace,
  ValueType,
} from '@opentelemetry/api';
import {
  ATTR_ERROR_TYPE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_REQUEST_METHOD_ORIGINAL,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_NETWORK_PEER_ADDRESS,
  ATTR_NETWORK_PEER_PORT,
  ATTR_NETWORK_PROTOCOL_VERSION,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_URL_FULL,
  ATTR_URL_PATH,
  ATTR_URL_QUERY,
  ATTR_URL_SCHEME,
  ATTR_USER_AGENT_ORIGINAL,
  METRIC_HTTP_CLIENT_REQUEST_DURATION,
} from '@opentelemetry/semantic-conventions';

/** @knipignore */
import { PACKAGE_NAME, PACKAGE_VERSION } from './version';

import {
  ListenerRecord,
  RequestHeadersMessage,
  RequestMessage,
  RequestTrailersMessage,
  ResponseHeadersMessage,
} from './internal-types';
import { UndiciInstrumentationConfig, UndiciRequest } from './types';
import { redactQueryString, redactUrl } from './redact-url';

interface InstrumentationRecord {
  span: Span;
  attributes: Attributes;
  startTime: number;
}

const KNOWN_METHODS = new Set([
  'CONNECT',
  'OPTIONS',
  'HEAD',
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'TRACE',
  // QUERY from https://datatracker.ietf.org/doc/draft-ietf-httpbis-safe-method-w-body/
  'QUERY',
]);

const SCHEME_PORTS: Record<string, number> = {
  https: 443,
  http: 80,
};

const METRICS_ATTRIBUTE_KEYS = [
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_URL_SCHEME,
  ATTR_ERROR_TYPE,
  ATTR_NETWORK_PROTOCOL_VERSION,
] as const;

const SPAN_STATUS_UNSET = { code: SpanStatusCode.UNSET };
const SPAN_STATUS_ERROR = { code: SpanStatusCode.ERROR };

// A combination of https://github.com/elastic/apm-agent-nodejs and
// https://github.com/gadget-inc/opentelemetry-instrumentations/blob/main/packages/opentelemetry-instrumentation-undici/src/index.ts
export class UndiciInstrumentation extends InstrumentationBase<UndiciInstrumentationConfig> {
  // Keep ref to avoid https://github.com/nodejs/node/issues/42170 bug and for
  // unsubscribing.
  declare private _channelSubs: Array<ListenerRecord>;
  private _recordFromReq = new WeakMap<UndiciRequest, InstrumentationRecord>();

  declare private _httpClientDurationHistogram: Histogram;

  constructor(config: UndiciInstrumentationConfig = {}) {
    super(PACKAGE_NAME, PACKAGE_VERSION, config);
  }

  /** Merges settings from declarative config into the current config. */
  setConfigProvider(configProvider: ConfigProvider): void {
    const config = readDeclarativeConfig({
      configProvider,
      instrumentationName: this.instrumentationName,
      currentConfig: this.getConfig() as Record<string, unknown>,
      diag: this._diag,
      reader: (own, general): Partial<UndiciInstrumentationConfig> => ({
        requireParentforSpans: own.getBoolean('require_parent_for_spans'),
        headersToSpanAttributes: {
          requestHeaders: general.getStringArray(
            'http.client.request_captured_headers'
          ),
          responseHeaders: general.getStringArray(
            'http.client.response_captured_headers'
          ),
        },
      }),
    });

    if (Object.keys(config).length > 0) {
      this.setConfig({ ...this.getConfig(), ...config });
    }
  }

  // No need to instrument files/modules
  protected override init() {
    return undefined;
  }

  override disable(): void {
    super.disable();
    this._channelSubs.forEach(sub => sub.unsubscribe());
    this._channelSubs.length = 0;
  }

  override enable(): void {
    // "enabled" handling is currently a bit messy with InstrumentationBase.
    // If constructed with `{enabled: false}`, this `.enable()` is still called,
    // and `this.getConfig().enabled !== this.isEnabled()`, creating confusion.
    //
    // For now, this class will setup for instrumenting if `.enable()` is
    // called, but use `this.getConfig().enabled` to determine if
    // instrumentation should be generated. This covers the more likely common
    // case of config being given a construction time, rather than later via
    // `instance.enable()`, `.disable()`, or `.setConfig()` calls.
    super.enable();

    // This method is called by the super-class constructor before ours is
    // called. So we need to ensure the property is initalized.
    this._channelSubs = this._channelSubs || [];

    // Avoid to duplicate subscriptions
    if (this._channelSubs.length > 0) {
      return;
    }

    this.subscribeToChannel(
      'undici:request:create',
      this.onRequestCreated.bind(this)
    );
    this.subscribeToChannel(
      'undici:client:sendHeaders',
      this.onRequestHeaders.bind(this)
    );
    this.subscribeToChannel(
      'undici:request:headers',
      this.onResponseHeaders.bind(this)
    );
    this.subscribeToChannel('undici:request:trailers', this.onDone.bind(this));
    this.subscribeToChannel('undici:request:error', this.onError.bind(this));
  }

  protected override _updateMetricInstruments() {
    this._httpClientDurationHistogram = this.meter.createHistogram(
      METRIC_HTTP_CLIENT_REQUEST_DURATION,
      {
        description: 'Measures the duration of outbound HTTP requests.',
        unit: 's',
        valueType: ValueType.DOUBLE,
        advice: {
          explicitBucketBoundaries: [
            0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5,
            7.5, 10,
          ],
        },
      }
    );
  }

  private subscribeToChannel(
    diagnosticChannel: string,
    onMessage: (message: any, name: string | symbol) => void
  ) {
    diagch.subscribe(diagnosticChannel, onMessage);
    const unsubscribe = () => diagch.unsubscribe(diagnosticChannel, onMessage);

    this._channelSubs.push({
      name: diagnosticChannel,
      unsubscribe,
    });
  }

  private parseRequestHeaders(request: UndiciRequest) {
    const result = new Map<string, string | string[]>();

    if (Array.isArray(request.headers)) {
      // headers are an array [k1, v2, k2, v2] (undici v6+)
      // values could be string or a string[] for multiple values
      for (let i = 0; i < request.headers.length; i += 2) {
        const key = request.headers[i];
        const value = request.headers[i + 1];

        // Key should always be a string, but the types don't know that, and let's be safe
        if (typeof key === 'string') {
          result.set(key.toLowerCase(), value);
        }
      }
    } else if (typeof request.headers === 'string') {
      // headers are a raw string (undici v5)
      // headers could be repeated in several lines for multiple values
      const headers = request.headers.split('\r\n');
      for (const line of headers) {
        if (!line) {
          continue;
        }
        const colonIndex = line.indexOf(':');
        if (colonIndex === -1) {
          // Invalid header? Probably this can't happen, but again let's be safe.
          continue;
        }
        const key = line.substring(0, colonIndex).toLowerCase();
        const value = line.substring(colonIndex + 1).trim();
        const allValues = result.get(key);

        if (allValues && Array.isArray(allValues)) {
          allValues.push(value);
        } else if (allValues) {
          result.set(key, [allValues, value]);
        } else {
          result.set(key, value);
        }
      }
    }
    return result;
  }

  private getUserAgentHeader(request: UndiciRequest): string | undefined {
    const headers = request.headers;
    if (Array.isArray(headers)) {
      let lastValue: string | string[] | undefined;
      for (let i = 0; i < headers.length; i += 2) {
        const key = headers[i];
        if (
          typeof key === 'string' &&
          key.length === 10 &&
          key.toLowerCase() === 'user-agent'
        ) {
          lastValue = headers[i + 1];
        }
      }
      if (lastValue !== undefined) {
        return Array.isArray(lastValue)
          ? lastValue[lastValue.length - 1]
          : lastValue;
      }
      return undefined;
    }

    if (typeof headers === 'string') {
      let lastValue: string | undefined;
      let start = 0;
      const len = headers.length;
      while (start < len) {
        let end = headers.indexOf('\r\n', start);
        if (end === -1) {
          end = len;
        }
        if (end > start) {
          const colonIndex = headers.indexOf(':', start);
          if (
            colonIndex !== -1 &&
            colonIndex < end &&
            colonIndex - start === 10 &&
            headers.slice(start, colonIndex).toLowerCase() === 'user-agent'
          ) {
            lastValue = headers.slice(colonIndex + 1, end).trim();
          }
        }
        start = end + 2;
      }
      return lastValue;
    }

    return undefined;
  }

  // This is the 1st message we receive for each request (fired after request creation). Here we will
  // create the span and populate some atttributes, then link the span to the request for further
  // span processing
  private onRequestCreated({ request }: RequestMessage): void {
    // Ignore if:
    // - instrumentation is disabled
    // - ignored by config
    // - method is 'CONNECT'
    const config = this.getConfig();
    if (config.enabled === false || request.method === 'CONNECT') {
      return;
    }

    if (config.ignoreRequestHook) {
      const shouldIgnoreReq = safeExecuteInTheMiddle(
        () => config.ignoreRequestHook!(request),
        e => e && this._diag.error('caught ignoreRequestHook error: ', e),
        true
      );
      if (shouldIgnoreReq) {
        return;
      }
    }

    const startTime = performance.now();
    let requestUrl;
    try {
      requestUrl = new URL(request.path, request.origin);
    } catch (err) {
      this._diag.warn('could not determine url.full:', err);
      // Skip instrumenting this request.
      return;
    }
    const urlScheme = requestUrl.protocol.replace(':', '');
    const requestMethod = this.getRequestMethod(request.method);
    const attributes: Attributes = {
      [ATTR_HTTP_REQUEST_METHOD]: requestMethod,
      [ATTR_HTTP_REQUEST_METHOD_ORIGINAL]: request.method,
      [ATTR_URL_FULL]: redactUrl(requestUrl.toString()),
      [ATTR_URL_PATH]: requestUrl.pathname,
      [ATTR_URL_SCHEME]: urlScheme,
    };

    if (requestUrl.search) {
      // `url.query` is the query component without the leading '?'
      attributes[ATTR_URL_QUERY] = redactQueryString(
        requestUrl.search.slice(1)
      );
    }

    const serverAddress = requestUrl.hostname;
    const serverPort = requestUrl.port
      ? Number(requestUrl.port)
      : SCHEME_PORTS[urlScheme];

    attributes[ATTR_SERVER_ADDRESS] = serverAddress;
    if (typeof serverPort === 'number' && !Number.isNaN(serverPort)) {
      attributes[ATTR_SERVER_PORT] = serverPort;
    }

    // Get user agent from headers
    const userAgent = this.getUserAgentHeader(request);
    if (userAgent) {
      attributes[ATTR_USER_AGENT_ORIGINAL] = userAgent;
    }

    // Get attributes from the hook if present
    if (config.startSpanHook) {
      const hookAttributes = safeExecuteInTheMiddle(
        () => config.startSpanHook!(request),
        e => e && this._diag.error('caught startSpanHook error: ', e),
        true
      );
      if (hookAttributes) {
        for (const key of Object.keys(hookAttributes)) {
          attributes[key] = hookAttributes[key];
        }
      }
    }

    // Check if parent span is required via config and:
    // - if a parent is required but not present, we use a `NoopSpan` to still
    //   propagate context without recording it.
    // - create a span otherwise
    const activeCtx = context.active();
    const currentSpan = trace.getSpan(activeCtx);
    let span: Span;

    if (
      config.requireParentforSpans &&
      (!currentSpan || !trace.isSpanContextValid(currentSpan.spanContext()))
    ) {
      span = trace.wrapSpanContext(INVALID_SPAN_CONTEXT);
    } else {
      span = this.tracer.startSpan(
        requestMethod === '_OTHER' ? 'HTTP' : requestMethod,
        {
          kind: SpanKind.CLIENT,
          attributes: attributes,
        },
        activeCtx
      );
    }

    // Execute the request hook if defined
    if (config.requestHook) {
      safeExecuteInTheMiddle(
        () => config.requestHook!(span, request),
        e => e && this._diag.error('caught requestHook error: ', e),
        true
      );
    }

    // Context propagation goes last so no hook can tamper
    // the propagation headers
    const requestContext = trace.setSpan(activeCtx, span);
    const addedHeaders: Record<string, string> = {};
    propagation.inject(requestContext, addedHeaders);

    const headerEntries = Object.entries(addedHeaders);

    for (let i = 0; i < headerEntries.length; i++) {
      const [k, v] = headerEntries[i];

      if (typeof request.addHeader === 'function') {
        request.addHeader(k, v);
      } else if (typeof request.headers === 'string') {
        request.headers += `${k}: ${v}\r\n`;
      } else if (Array.isArray(request.headers)) {
        // undici@6.11.0 accidentally, briefly removed `request.addHeader()`.
        request.headers.push(k, v);
      }
    }
    this._recordFromReq.set(request, { span, attributes, startTime });
  }

  // This is the 2nd message we receive for each request. It is fired when connection with
  // the remote is established and about to send the first byte. Here we do have info about the
  // remote address and port so we can populate some `network.*` attributes into the span
  private onRequestHeaders({ request, socket }: RequestHeadersMessage): void {
    const record = this._recordFromReq.get(request as UndiciRequest);

    if (!record) {
      return;
    }

    const config = this.getConfig();
    const { span } = record;
    const { remoteAddress, remotePort, alpnProtocol } = socket;
    const spanAttributes: Attributes = {
      [ATTR_NETWORK_PEER_ADDRESS]: remoteAddress,
      [ATTR_NETWORK_PEER_PORT]: remotePort,
      // undici only ever offers `http/1.1` and, with `allowH2`, `h2` as ALPN
      // protocols; a connection that negotiated neither is HTTP/1.1.
      [ATTR_NETWORK_PROTOCOL_VERSION]: alpnProtocol === 'h2' ? '2' : '1.1',
    };

    // After hooks have been processed (which may modify request headers)
    // we can collect the headers based on the configuration
    if (config.headersToSpanAttributes?.requestHeaders) {
      const headersToAttribs = new Set(
        config.headersToSpanAttributes.requestHeaders.map(n => n.toLowerCase())
      );
      const headersMap = this.parseRequestHeaders(request);

      for (const [name, value] of headersMap.entries()) {
        if (headersToAttribs.has(name)) {
          const attrValue = Array.isArray(value) ? value : [value];
          spanAttributes[`http.request.header.${name}`] = attrValue;
        }
      }
    }

    span.setAttributes(spanAttributes);
    record.attributes = Object.assign(record.attributes, spanAttributes);
  }

  // This is the 3rd message we get for each request and it's fired when the server
  // headers are received, body may not be accessible yet.
  // From the response headers we can set the status and content length
  private onResponseHeaders({
    request,
    response,
  }: ResponseHeadersMessage): void {
    const record = this._recordFromReq.get(request);

    if (!record) {
      return;
    }

    const { span, attributes } = record;
    const isError = response.statusCode >= 400;
    const spanAttributes: Attributes = {
      [ATTR_HTTP_RESPONSE_STATUS_CODE]: response.statusCode,
    };

    if (isError) {
      spanAttributes[ATTR_ERROR_TYPE] = String(response.statusCode);
    }

    const config = this.getConfig();

    // Execute the response hook if defined
    if (config.responseHook) {
      safeExecuteInTheMiddle(
        () => config.responseHook!(span, { request, response }),
        e => e && this._diag.error('caught responseHook error: ', e),
        true
      );
    }

    if (config.headersToSpanAttributes?.responseHeaders) {
      const headersToAttribs = new Set();
      config.headersToSpanAttributes?.responseHeaders.forEach(name =>
        headersToAttribs.add(name.toLowerCase())
      );

      for (let idx = 0; idx < response.headers.length; idx = idx + 2) {
        const name = response.headers[idx].toString().toLowerCase();
        const value = response.headers[idx + 1];

        if (headersToAttribs.has(name)) {
          const attrName = `http.response.header.${name}`;
          if (!Object.hasOwn(spanAttributes, attrName)) {
            spanAttributes[attrName] = [value.toString()];
          } else {
            (spanAttributes[attrName] as string[]).push(value.toString());
          }
        }
      }
    }

    span.setAttributes(spanAttributes);
    span.setStatus(isError ? SPAN_STATUS_ERROR : SPAN_STATUS_UNSET);
    record.attributes = Object.assign(attributes, spanAttributes);
  }

  // This is the last event we receive if the request went without any errors
  private onDone({ request }: RequestTrailersMessage): void {
    const record = this._recordFromReq.get(request);

    if (!record) {
      return;
    }
    const { span, attributes, startTime } = record;

    // End the span
    span.end();
    this._recordFromReq.delete(request);

    // Record metrics
    this.recordRequestDuration(attributes, startTime);
  }

  // This is the event we get when something is wrong in the request like
  // - invalid options when calling `fetch` global API or any undici method for request
  // - connectivity errors such as unreachable host
  // - requests aborted through an `AbortController.signal`
  // NOTE: server errors are considered valid responses and it's the lib consumer
  // who should deal with that.
  private onError({ request, error }: any): void {
    const record = this._recordFromReq.get(request);

    if (!record) {
      return;
    }

    const { span, attributes, startTime } = record;

    // Per OTel HTTP spec: if the request was intentionally cancelled via an
    // AbortController signal, it SHOULD NOT be treated as an error.
    // Span status should be left unset and error.type should not be set.
    // https://opentelemetry.io/docs/specs/semconv/http/http-spans/#http-client
    const isAbort =
      error.name === 'AbortError' ||
      (typeof DOMException !== 'undefined' &&
        error instanceof DOMException &&
        error.code === DOMException.ABORT_ERR);

    if (isAbort) {
      span.end();
    } else {
      // error.type must be a low-cardinality class of error per semconv, and an
      // empty value collapses into a duplicate series on Prometheus-based
      // exporters. Use the error code/name, never the free-form, possibly empty
      // message.
      const errorType = error.code || error.name || 'Error';
      attributes[ATTR_ERROR_TYPE] = errorType;
      span.setAttribute(ATTR_ERROR_TYPE, errorType);

      span.recordException(error);
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error.message,
      });
      span.end();
    }

    this._recordFromReq.delete(request);
    this.recordRequestDuration(attributes, startTime);
  }

  private recordRequestDuration(attributes: Attributes, startTime: number) {
    // Time to record metrics
    const metricsAttributes: Attributes = {};
    // Get the attribs already in span attributes
    for (let i = 0; i < METRICS_ATTRIBUTE_KEYS.length; i++) {
      const key = METRICS_ATTRIBUTE_KEYS[i];
      if (key in attributes) {
        metricsAttributes[key] = attributes[key];
      }
    }

    // Take the duration and record it
    const durationSeconds = (performance.now() - startTime) / 1000;
    this._httpClientDurationHistogram.record(
      durationSeconds,
      metricsAttributes
    );
  }

  private getRequestMethod(original: string): string {
    if (KNOWN_METHODS.has(original)) {
      return original;
    }

    const upper = original.toUpperCase();
    if (KNOWN_METHODS.has(upper)) {
      return upper;
    }

    return '_OTHER';
  }
}

/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import { Span } from '@opentelemetry/api';
import { InstrumentationConfig } from '@opentelemetry/instrumentation';

export enum KoaLayerType {
  ROUTER = 'router',
  MIDDLEWARE = 'middleware',
}

/**
 * Information about the current Koa middleware layer
 * The middleware layer type is any by default.
 * For router layers, use the types bundled with `@koa/router` v15 or later.
 *
 * Example use in a custom attribute function:
 * ```ts
 * import type { RouterContext, RouterMiddleware } from '@koa/router';
 *
 * const koaConfig: KoaInstrumentationConfig<RouterContext, RouterMiddleware> = {
 *   requestHook: (span, info) => {
 *     span.setAttribute('http.method', info.context.request.method);
 *   },
 * };
 * ```
 */
export type KoaRequestInfo<KoaContextType = any, KoaMiddlewareType = any> = {
  context: KoaContextType;
  middlewareLayer: KoaMiddlewareType;
  layerType: KoaLayerType;
};

/**
 * Function that can be used to add custom attributes to the current span
 * @param span - The Express middleware layer span.
 * @param context - The current KoaContext.
 */
export interface KoaRequestCustomAttributeFunction<
  KoaContextType = any,
  KoaMiddlewareType = any,
> {
  (span: Span, info: KoaRequestInfo<KoaContextType, KoaMiddlewareType>): void;
}

/**
 * Options available for the Koa Instrumentation (see [documentation](https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-Instrumentation-koa#koa-Instrumentation-options))
 */
export interface KoaInstrumentationConfig<
  KoaContextType = any,
  KoaMiddlewareType = any,
> extends InstrumentationConfig {
  /** Ignore specific layers based on their type */
  ignoreLayersType?: KoaLayerType[];
  /** Function for adding custom attributes to each middleware layer span */
  requestHook?: KoaRequestCustomAttributeFunction<
    KoaContextType,
    KoaMiddlewareType
  >;
}

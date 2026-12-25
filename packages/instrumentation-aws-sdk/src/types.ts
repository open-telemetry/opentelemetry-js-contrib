/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import { Span } from '@opentelemetry/api';
import type { ContentCaptureMode } from '@opentelemetry/genai-util';
import { InstrumentationConfig } from '@opentelemetry/instrumentation';

export type CommandInput = Record<string, any>;

/**
 * These are normalized request and response.
 * They organize the relevant data in one interface which can be processed in a
 * uniform manner in hooks
 */
export interface NormalizedRequest {
  serviceName: string;
  commandName: string;
  commandInput: CommandInput;
  region?: string;
  /**
   * URL of the resolved service endpoint, once known (it is resolved while the
   * request is being sent, so it is not yet set in the pre-request hooks).
   */
  endpoint?: string;
}
export interface NormalizedResponse {
  data: any;
  request: NormalizedRequest;
  requestId: string;
  /** Raw HTTP response headers, when available. */
  headers?: Record<string, string>;
}

export interface AwsSdkRequestHookInformation {
  moduleVersion?: string;
  request: NormalizedRequest;
}
export interface AwsSdkRequestCustomAttributeFunction {
  (span: Span, requestInfo: AwsSdkRequestHookInformation): void;
}

export interface AwsSdkResponseHookInformation {
  moduleVersion?: string;
  response: NormalizedResponse;
}

/**
 * span can be used to add custom attributes, or for any other need.
 * response is the object that is returned to the user calling the aws-sdk operation.
 * The response type and attributes on the response are client-specific.
 */
export interface AwsSdkResponseCustomAttributeFunction {
  (span: Span, responseInfo: AwsSdkResponseHookInformation): void;
}

/**
 * span can be used to modify the status.
 * As we have no response object, the request can be used to determine the failed aws-sdk operation.
 */
export interface AwsSdkExceptionCustomAttributeFunction {
  (span: Span, requestInfo: AwsSdkRequestHookInformation, err: any): void;
}

export type AwsSdkDynamoDBStatementSerializer = (
  operation: string,
  commandInput: CommandInput
) => string | undefined;

export interface AwsSdkInstrumentationConfig extends InstrumentationConfig {
  /** hook for adding custom attributes before request is sent to aws */
  preRequestHook?: AwsSdkRequestCustomAttributeFunction;

  /** hook for adding custom attributes when response is received from aws */
  responseHook?: AwsSdkResponseCustomAttributeFunction;

  /**
   * Hook for adding custom attributes when exception is received from aws.
   * This hook is only available with aws sdk v3
   */
  exceptionHook?: AwsSdkExceptionCustomAttributeFunction;

  /** custom serializer function for the db.statement attribute in DynamoDB spans */
  dynamoDBStatementSerializer?: AwsSdkDynamoDBStatementSerializer;

  /**
   * SNS phone numbers are masked in messaging destination attributes. Set this
   * to `true` to capture the full number in
   * `aws.sns.destination.phone_number`. The full value is personal data.
   */
  snsCaptureFullPhoneNumber?: boolean;

  /**
   * Most aws operation use http request under the hood.
   * if http instrumentation is enabled, each aws operation will also create
   * an http/s child describing the communication with amazon servers.
   * Setting the `suppressInternalInstrumentation` config value to `true` will
   * cause the instrumentation to suppress instrumentation of underlying operations,
   * effectively causing those http spans to be non-recordable.
   */
  suppressInternalInstrumentation?: boolean;

  /**
   * In some cases the context propagation headers may be found in the message payload
   * rather than the message attribute.
   * When this field is turned on the instrumentation will parse the payload and extract the
   * context from there.
   * Even if the field is on and MessageAttribute contains context propagation field are present,
   * the MessageAttribute will get priority.
   * By default it is off.
   */
  sqsExtractContextPropagationFromPayload?: boolean;

  /**
   * Controls capturing of GenAI content (prompts, completions, tool calls and
   * system instructions) for Bedrock Runtime operations.
   *
   * When specified, overrides `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` for
   * this instrumentation. Omit (`undefined`) to inherit the environment
   * variable, which defaults to `'no_content'`.
   * - `'no_content'`: no content is captured (default).
   * - `'span_only'`: content is captured on span attributes.
   */
  captureContent?: ContentCaptureMode;
}

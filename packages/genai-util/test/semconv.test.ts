/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import {
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_PROVIDER_NAME,
  ATTR_GEN_AI_REQUEST_MODEL,
  ATTR_GEN_AI_RESPONSE_MODEL,
  ATTR_GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
  ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS,
  ATTR_GEN_AI_INPUT_MESSAGES,
  ATTR_GEN_AI_OUTPUT_MESSAGES,
  ATTR_GEN_AI_PROMPT_VARIABLES,
  ATTR_GEN_AI_TOOL_TYPE,
  ATTR_GEN_AI_AGENT_VERSION,
  ATTR_GEN_AI_WORKFLOW_NAME,
  ATTR_GEN_AI_REQUEST_ENCODING_FORMATS,
  ATTR_GEN_AI_EMBEDDINGS_DIMENSION_COUNT,
  ATTR_GEN_AI_TOKEN_MODALITY,
  ATTR_GEN_AI_TOOL_DEFINITIONS,
  ATTR_GEN_AI_INPUT_MESSAGES_REF,
  ATTR_GEN_AI_OUTPUT_MESSAGES_REF,
  ATTR_GEN_AI_SYSTEM_INSTRUCTIONS_REF,
  ATTR_GEN_AI_TOOL_DEFINITIONS_REF,
  ATTR_GEN_AI_REQUEST_PREVIOUS_RESPONSE_ID,
  ATTR_GEN_AI_USAGE_TEXT_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_TEXT_OUTPUT_TOKENS,
  ATTR_GEN_AI_USAGE_TEXT_CACHE_READ_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_IMAGE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_IMAGE_OUTPUT_TOKENS,
  ATTR_GEN_AI_USAGE_IMAGE_CACHE_READ_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_AUDIO_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_AUDIO_OUTPUT_TOKENS,
  ATTR_GEN_AI_USAGE_AUDIO_CACHE_READ_INPUT_TOKENS,
  GEN_AI_FINISH_REASON_VALUE_INTERRUPTED,
  GEN_AI_OPERATION_NAME_VALUE_CHAT,
  GEN_AI_OPERATION_NAME_VALUE_INVOKE_AGENT,
  GEN_AI_OPERATION_NAME_VALUE_INVOKE_WORKFLOW,
  GEN_AI_OPERATION_NAME_VALUE_INVOKE_RUNNER,
  GEN_AI_OPERATION_NAME_VALUE_EXECUTE_TOOL,
  GEN_AI_PROVIDER_NAME_VALUE_OPENAI,
  GEN_AI_PROVIDER_NAME_VALUE_ANTHROPIC,
  GEN_AI_PROVIDER_NAME_VALUE_GCP_GEN_AI,
  GEN_AI_PROVIDER_NAME_VALUE_GCP_VERTEX_AI,
  GEN_AI_PROVIDER_NAME_VALUE_GCP_GEMINI,
  GEN_AI_PROVIDER_NAME_VALUE_MISTRAL,
  GEN_AI_PROVIDER_NAME_VALUE_OLLAMA,
  GEN_AI_TOKEN_MODALITY_VALUE_AUDIO,
  GEN_AI_TOKEN_MODALITY_VALUE_IMAGE,
  GEN_AI_TOKEN_MODALITY_VALUE_TEXT,
  GEN_AI_TOKEN_MODALITY_VALUE_UNKNOWN,
  GEN_AI_SCHEMA_URL,
  METRIC_GEN_AI_CLIENT_OPERATION_DURATION,
  METRIC_GEN_AI_CLIENT_INFERENCE_DURATION,
  METRIC_GEN_AI_CLIENT_EMBEDDINGS_DURATION,
  METRIC_GEN_AI_CLIENT_EMBEDDINGS_OPERATION_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INVOKE_AGENT_DURATION,
  METRIC_GEN_AI_INVOKE_AGENT_DURATION,
  METRIC_GEN_AI_INVOKE_AGENT_INFERENCE_CALLS,
  METRIC_GEN_AI_INVOKE_AGENT_TOOL_CALLS,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_READ_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_WRITE_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_REASONING_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_TIME_TO_FIRST_CHUNK,
  METRIC_GEN_AI_CLIENT_INFERENCE_TIME_PER_OUTPUT_CHUNK,
  EVENT_GEN_AI_CLIENT_INFERENCE_OPERATION_DETAILS,
  EVENT_GEN_AI_CLIENT_OPERATION_EXCEPTION,
  EVENT_GEN_AI_INVOKE_AGENT_EXCEPTION,
  EVENT_GEN_AI_CLIENT_INVOKE_AGENT_EXCEPTION,
} from '../src/semconv';

describe('GenAI Semantic Conventions', () => {
  it('should define expected schema URL', () => {
    assert.strictEqual(
      GEN_AI_SCHEMA_URL,
      'https://opentelemetry.io/schemas/semconv-genai-dev/0.1.0-dev'
    );
  });

  it('should define expected attribute names', () => {
    assert.strictEqual(ATTR_GEN_AI_OPERATION_NAME, 'gen_ai.operation.name');
    assert.strictEqual(ATTR_GEN_AI_PROVIDER_NAME, 'gen_ai.provider.name');
    assert.strictEqual(ATTR_GEN_AI_REQUEST_MODEL, 'gen_ai.request.model');
    assert.strictEqual(ATTR_GEN_AI_RESPONSE_MODEL, 'gen_ai.response.model');
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_INPUT_TOKENS,
      'gen_ai.usage.input_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
      'gen_ai.usage.output_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
      'gen_ai.usage.reasoning.output_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
      'gen_ai.usage.cache_read.input_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS,
      'gen_ai.usage.cache_write.input_tokens'
    );
    assert.strictEqual(ATTR_GEN_AI_INPUT_MESSAGES, 'gen_ai.input.messages');
    assert.strictEqual(ATTR_GEN_AI_OUTPUT_MESSAGES, 'gen_ai.output.messages');
    assert.strictEqual(ATTR_GEN_AI_PROMPT_VARIABLES, 'gen_ai.prompt.variables');
    assert.strictEqual(ATTR_GEN_AI_TOOL_TYPE, 'gen_ai.tool.type');
    assert.strictEqual(ATTR_GEN_AI_AGENT_VERSION, 'gen_ai.agent.version');
    assert.strictEqual(ATTR_GEN_AI_WORKFLOW_NAME, 'gen_ai.workflow.name');
    assert.strictEqual(
      ATTR_GEN_AI_REQUEST_ENCODING_FORMATS,
      'gen_ai.request.encoding_formats'
    );
    assert.strictEqual(
      ATTR_GEN_AI_EMBEDDINGS_DIMENSION_COUNT,
      'gen_ai.embeddings.dimension.count'
    );
    assert.strictEqual(ATTR_GEN_AI_TOKEN_MODALITY, 'gen_ai.token.modality');
    assert.strictEqual(ATTR_GEN_AI_TOOL_DEFINITIONS, 'gen_ai.tool.definitions');
    assert.strictEqual(
      ATTR_GEN_AI_INPUT_MESSAGES_REF,
      'gen_ai.input.messages_ref'
    );
    assert.strictEqual(
      ATTR_GEN_AI_OUTPUT_MESSAGES_REF,
      'gen_ai.output.messages_ref'
    );
    assert.strictEqual(
      ATTR_GEN_AI_SYSTEM_INSTRUCTIONS_REF,
      'gen_ai.system_instructions_ref'
    );
    assert.strictEqual(
      ATTR_GEN_AI_TOOL_DEFINITIONS_REF,
      'gen_ai.tool.definitions_ref'
    );
    assert.strictEqual(
      ATTR_GEN_AI_REQUEST_PREVIOUS_RESPONSE_ID,
      'gen_ai.request.previous_response.id'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_TEXT_INPUT_TOKENS,
      'gen_ai.usage.text.input_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_TEXT_OUTPUT_TOKENS,
      'gen_ai.usage.text.output_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_TEXT_CACHE_READ_INPUT_TOKENS,
      'gen_ai.usage.text.cache_read.input_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_IMAGE_INPUT_TOKENS,
      'gen_ai.usage.image.input_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_IMAGE_OUTPUT_TOKENS,
      'gen_ai.usage.image.output_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_IMAGE_CACHE_READ_INPUT_TOKENS,
      'gen_ai.usage.image.cache_read.input_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_AUDIO_INPUT_TOKENS,
      'gen_ai.usage.audio.input_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_AUDIO_OUTPUT_TOKENS,
      'gen_ai.usage.audio.output_tokens'
    );
    assert.strictEqual(
      ATTR_GEN_AI_USAGE_AUDIO_CACHE_READ_INPUT_TOKENS,
      'gen_ai.usage.audio.cache_read.input_tokens'
    );
  });

  it('should define expected constant values', () => {
    assert.strictEqual(GEN_AI_OPERATION_NAME_VALUE_CHAT, 'chat');
    assert.strictEqual(
      GEN_AI_OPERATION_NAME_VALUE_INVOKE_AGENT,
      'invoke_agent'
    );
    assert.strictEqual(
      GEN_AI_OPERATION_NAME_VALUE_INVOKE_WORKFLOW,
      'invoke_workflow'
    );
    assert.strictEqual(
      GEN_AI_OPERATION_NAME_VALUE_INVOKE_RUNNER,
      'invoke_runner'
    );
    assert.strictEqual(
      GEN_AI_OPERATION_NAME_VALUE_EXECUTE_TOOL,
      'execute_tool'
    );
    assert.strictEqual(GEN_AI_PROVIDER_NAME_VALUE_OPENAI, 'openai');
    assert.strictEqual(GEN_AI_PROVIDER_NAME_VALUE_ANTHROPIC, 'anthropic');
    assert.strictEqual(GEN_AI_PROVIDER_NAME_VALUE_GCP_GEN_AI, 'gcp.gen_ai');
    assert.strictEqual(
      GEN_AI_PROVIDER_NAME_VALUE_GCP_VERTEX_AI,
      'gcp.vertex_ai'
    );
    assert.strictEqual(GEN_AI_PROVIDER_NAME_VALUE_GCP_GEMINI, 'gcp.gemini');
    assert.strictEqual(GEN_AI_PROVIDER_NAME_VALUE_MISTRAL, 'mistral');
    assert.strictEqual(GEN_AI_PROVIDER_NAME_VALUE_OLLAMA, 'ollama');
    assert.strictEqual(GEN_AI_TOKEN_MODALITY_VALUE_AUDIO, 'audio');
    assert.strictEqual(GEN_AI_TOKEN_MODALITY_VALUE_IMAGE, 'image');
    assert.strictEqual(GEN_AI_TOKEN_MODALITY_VALUE_TEXT, 'text');
    assert.strictEqual(GEN_AI_TOKEN_MODALITY_VALUE_UNKNOWN, 'unknown');
    assert.strictEqual(GEN_AI_FINISH_REASON_VALUE_INTERRUPTED, 'interrupted');
  });

  it('should define expected metric and event names', () => {
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_OPERATION_DURATION,
      'gen_ai.client.operation.duration'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INFERENCE_DURATION,
      'gen_ai.client.inference.duration'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_EMBEDDINGS_DURATION,
      'gen_ai.client.embeddings.duration'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_EMBEDDINGS_OPERATION_INPUT_TOKENS,
      'gen_ai.client.embeddings.operation.input_tokens'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS,
      'gen_ai.client.inference.operation.input_tokens'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS,
      'gen_ai.client.inference.operation.output_tokens'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS,
      'gen_ai.client.inference.usage.input_tokens'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS,
      'gen_ai.client.inference.usage.output_tokens'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_READ_INPUT_TOKENS,
      'gen_ai.client.inference.usage.cache_read.input_tokens'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_WRITE_INPUT_TOKENS,
      'gen_ai.client.inference.usage.cache_write.input_tokens'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_REASONING_OUTPUT_TOKENS,
      'gen_ai.client.inference.usage.reasoning.output_tokens'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INFERENCE_TIME_TO_FIRST_CHUNK,
      'gen_ai.client.inference.time_to_first_chunk'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INFERENCE_TIME_PER_OUTPUT_CHUNK,
      'gen_ai.client.inference.time_per_output_chunk'
    );
    assert.strictEqual(
      EVENT_GEN_AI_CLIENT_INFERENCE_OPERATION_DETAILS,
      'gen_ai.client.inference.operation.details'
    );
    assert.strictEqual(
      EVENT_GEN_AI_CLIENT_OPERATION_EXCEPTION,
      'gen_ai.client.operation.exception'
    );
    assert.strictEqual(
      METRIC_GEN_AI_INVOKE_AGENT_DURATION,
      'gen_ai.invoke_agent.duration'
    );
    assert.strictEqual(
      METRIC_GEN_AI_INVOKE_AGENT_INFERENCE_CALLS,
      'gen_ai.invoke_agent.inference_calls'
    );
    assert.strictEqual(
      METRIC_GEN_AI_INVOKE_AGENT_TOOL_CALLS,
      'gen_ai.invoke_agent.tool_calls'
    );
    assert.strictEqual(
      METRIC_GEN_AI_CLIENT_INVOKE_AGENT_DURATION,
      'gen_ai.client.invoke_agent.duration'
    );
    assert.strictEqual(
      EVENT_GEN_AI_INVOKE_AGENT_EXCEPTION,
      'gen_ai.invoke_agent.exception'
    );
    assert.strictEqual(
      EVENT_GEN_AI_CLIENT_INVOKE_AGENT_EXCEPTION,
      'gen_ai.client.invoke_agent.exception'
    );
  });
});

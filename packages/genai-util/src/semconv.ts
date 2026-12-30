/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 * Semantic conventions in this file are defined locally rather than imported from
 * `@opentelemetry/semantic-conventions/incubating`.
 *
 * These conventions were referenced from the repository
 * https://github.com/open-telemetry/semantic-conventions-genai at commit ID
 * f6929856c11c99f2c39fd66456cecc3251ac5f44
 *
 * Rationale:
 * Per OpenTelemetry JavaScript Contrib repository guidelines (GUIDELINES.md),
 * packages must not depend on `@opentelemetry/semantic-conventions/incubating`
 * because incubating semantic conventions are experimental/unstable and subject
 * to breaking changes across minor releases.
 *
 * @see https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md
 * @see https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-embeddings.md
 * @see https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-agent-spans.md
 * @see https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-invoke-agent.md
 * @see https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-events.md
 * @see https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-metrics.md
 * @see https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-token-metrics.md
 */

// ============================================================================
// Schema URL
// ============================================================================

/**
 * The OpenTelemetry schema URL for GenAI semantic conventions.
 *
 * Uses the latest published `semantic-conventions-genai` release schema URL
 * (`v0.1.0`) while tracking post-`v0.1.0` metric updates from commit `f6929856`
 * (`error.type` on inference usage counters and updated duration bucket
 * boundaries). Update to `0.2.0-dev` once `v0.2.0` is released.
 */
export const GEN_AI_SCHEMA_URL =
  'https://opentelemetry.io/schemas/semconv-genai-dev/0.1.0-dev' as const;

// ============================================================================
// Span Attributes
// ============================================================================

/**
 * The name of the operation being performed.
 *
 * @example chat
 * @example text_completion
 * @example embeddings
 * @example generate_content
 * @example execute_tool
 */
export const ATTR_GEN_AI_OPERATION_NAME = 'gen_ai.operation.name' as const;

/**
 * The Generative AI provider as identified by the client or server instrumentation.
 *
 * @example openai
 * @example anthropic
 * @example aws.bedrock
 * @example gcp.gemini
 */
export const ATTR_GEN_AI_PROVIDER_NAME = 'gen_ai.provider.name' as const;

/**
 * The name of the GenAI model a request is being made to.
 *
 * @example gpt-4o
 * @example claude-3-5-sonnet-20241022
 * @example gemini-1.5-pro
 */
export const ATTR_GEN_AI_REQUEST_MODEL = 'gen_ai.request.model' as const;

/**
 * The temperature setting for the GenAI request.
 *
 * @example 0.7
 */
export const ATTR_GEN_AI_REQUEST_TEMPERATURE =
  'gen_ai.request.temperature' as const;

/**
 * The top_p sampling setting for the GenAI request.
 *
 * @example 0.95
 */
export const ATTR_GEN_AI_REQUEST_TOP_P = 'gen_ai.request.top_p' as const;

/**
 * The top_k sampling setting for the GenAI request.
 *
 * @example 40
 */
export const ATTR_GEN_AI_REQUEST_TOP_K = 'gen_ai.request.top_k' as const;

/**
 * The maximum number of tokens the model should generate in response.
 *
 * @example 4096
 */
export const ATTR_GEN_AI_REQUEST_MAX_TOKENS =
  'gen_ai.request.max_tokens' as const;

/**
 * List of sequences that will cause the model to stop generating tokens.
 *
 * @example ["\n\n", "STOP"]
 */
export const ATTR_GEN_AI_REQUEST_STOP_SEQUENCES =
  'gen_ai.request.stop_sequences' as const;

/**
 * The frequency penalty setting for the GenAI request.
 *
 * @example 0.5
 */
export const ATTR_GEN_AI_REQUEST_FREQUENCY_PENALTY =
  'gen_ai.request.frequency_penalty' as const;

/**
 * The presence penalty setting for the GenAI request.
 *
 * @example 0.5
 */
export const ATTR_GEN_AI_REQUEST_PRESENCE_PENALTY =
  'gen_ai.request.presence_penalty' as const;

/**
 * The number of choices requested by the client.
 *
 * @example 1
 */
export const ATTR_GEN_AI_REQUEST_CHOICE_COUNT =
  'gen_ai.request.choice.count' as const;

/**
 * Requests with same seed value more likely to return same result.
 *
 * @example 42
 */
export const ATTR_GEN_AI_REQUEST_SEED = 'gen_ai.request.seed' as const;

/**
 * The target modalities/formats of the generated response.
 *
 * @example ["text"]
 */
export const ATTR_GEN_AI_REQUEST_ENCODING_FORMATS =
  'gen_ai.request.encoding_formats' as const;

/**
 * The number of dimensions the resulting output embeddings should have.
 *
 * @example 512
 * @example 1536
 */
export const ATTR_GEN_AI_EMBEDDINGS_DIMENSION_COUNT =
  'gen_ai.embeddings.dimension.count' as const;

/**
 * The unique identifier for a GenAI response.
 *
 * @example chatcmpl-123
 * @example msg_01XyZ...
 */
export const ATTR_GEN_AI_RESPONSE_ID = 'gen_ai.response.id' as const;

/**
 * The name of the model that generated the response.
 *
 * @example gpt-4o-2024-08-06
 */
export const ATTR_GEN_AI_RESPONSE_MODEL = 'gen_ai.response.model' as const;

/**
 * Array of reasons why the model stopped generating tokens for each response choice.
 *
 * @example ["stop"]
 * @example ["tool_call"]
 */
export const ATTR_GEN_AI_RESPONSE_FINISH_REASONS =
  'gen_ai.response.finish_reasons' as const;

/**
 * The number of tokens contained in the request input / prompt.
 *
 * @example 128
 */
export const ATTR_GEN_AI_USAGE_INPUT_TOKENS =
  'gen_ai.usage.input_tokens' as const;

/**
 * The number of tokens contained in the response output / completion.
 *
 * @example 256
 */
export const ATTR_GEN_AI_USAGE_OUTPUT_TOKENS =
  'gen_ai.usage.output_tokens' as const;

/**
 * The number of tokens used for model reasoning / thinking.
 *
 * @example 128
 */
export const ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS =
  'gen_ai.usage.reasoning.output_tokens' as const;

/**
 * The number of cached tokens read from the prompt cache.
 *
 * @example 64
 */
export const ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS =
  'gen_ai.usage.cache_read.input_tokens' as const;

/**
 * The number of tokens written to create the prompt cache.
 *
 * @example 128
 */
export const ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS =
  'gen_ai.usage.cache_write.input_tokens' as const;

/**
 * The number of text input tokens used in the operation.
 */
export const ATTR_GEN_AI_USAGE_TEXT_INPUT_TOKENS =
  'gen_ai.usage.text.input_tokens' as const;

/**
 * The number of text output tokens generated in the operation.
 */
export const ATTR_GEN_AI_USAGE_TEXT_OUTPUT_TOKENS =
  'gen_ai.usage.text.output_tokens' as const;

/**
 * The number of cached text input tokens read from the prompt cache.
 */
export const ATTR_GEN_AI_USAGE_TEXT_CACHE_READ_INPUT_TOKENS =
  'gen_ai.usage.text.cache_read.input_tokens' as const;

/**
 * The number of image input tokens used in the operation.
 */
export const ATTR_GEN_AI_USAGE_IMAGE_INPUT_TOKENS =
  'gen_ai.usage.image.input_tokens' as const;

/**
 * The number of image output tokens generated in the operation.
 */
export const ATTR_GEN_AI_USAGE_IMAGE_OUTPUT_TOKENS =
  'gen_ai.usage.image.output_tokens' as const;

/**
 * The number of cached image input tokens read from the prompt cache.
 */
export const ATTR_GEN_AI_USAGE_IMAGE_CACHE_READ_INPUT_TOKENS =
  'gen_ai.usage.image.cache_read.input_tokens' as const;

/**
 * The number of audio input tokens used in the operation.
 */
export const ATTR_GEN_AI_USAGE_AUDIO_INPUT_TOKENS =
  'gen_ai.usage.audio.input_tokens' as const;

/**
 * The number of audio output tokens generated in the operation.
 */
export const ATTR_GEN_AI_USAGE_AUDIO_OUTPUT_TOKENS =
  'gen_ai.usage.audio.output_tokens' as const;

/**
 * The number of cached audio input tokens read from the prompt cache.
 */
export const ATTR_GEN_AI_USAGE_AUDIO_CACHE_READ_INPUT_TOKENS =
  'gen_ai.usage.audio.cache_read.input_tokens' as const;

/**
 * The modality of the tokens being counted.
 * When the provider does not break usage down by modality and the modality cannot be reliably determined, instrumentations SHOULD report the tokens under the unknown modality.
 *
 * @example audio
 * @example unknown
 */
export const ATTR_GEN_AI_TOKEN_MODALITY = 'gen_ai.token.modality' as const;

/**
 * The chat history provided to the model as an input.
 */
export const ATTR_GEN_AI_INPUT_MESSAGES = 'gen_ai.input.messages' as const;

/**
 * Messages returned by the model where each message represents a specific response choice.
 */
export const ATTR_GEN_AI_OUTPUT_MESSAGES = 'gen_ai.output.messages' as const;

/**
 * System instructions provided to the model.
 */
export const ATTR_GEN_AI_SYSTEM_INSTRUCTIONS =
  'gen_ai.system_instructions' as const;

/**
 * The tool definitions available to the model or agent.
 */
export const ATTR_GEN_AI_TOOL_DEFINITIONS = 'gen_ai.tool.definitions' as const;

/**
 * Reference URI to the chat history provided to the model or agent as input.
 */
export const ATTR_GEN_AI_INPUT_MESSAGES_REF =
  'gen_ai.input.messages_ref' as const;

/**
 * Reference URI to the messages returned by the model or agent.
 */
export const ATTR_GEN_AI_OUTPUT_MESSAGES_REF =
  'gen_ai.output.messages_ref' as const;

/**
 * Reference URI to the system instructions provided to the model or agent.
 */
export const ATTR_GEN_AI_SYSTEM_INSTRUCTIONS_REF =
  'gen_ai.system_instructions_ref' as const;

/**
 * Reference URI to the tool definitions available to the model or agent.
 */
export const ATTR_GEN_AI_TOOL_DEFINITIONS_REF =
  'gen_ai.tool.definitions_ref' as const;

/**
 * Unique identifier of the previous response when chaining stateful interactions.
 */
export const ATTR_GEN_AI_REQUEST_PREVIOUS_RESPONSE_ID =
  'gen_ai.request.previous_response.id' as const;

/**
 * Represents the content type requested by the client.
 */
export const ATTR_GEN_AI_OUTPUT_TYPE = 'gen_ai.output.type' as const;

/**
 * Map of prompt template variable names to values.
 */
export const ATTR_GEN_AI_PROMPT_VARIABLES = 'gen_ai.prompt.variables' as const;

/**
 * The unique identifier for a conversation (session, thread).
 *
 * @example conv_5j66UpCpwteGg4YSxUnt7lPY
 */
export const ATTR_GEN_AI_CONVERSATION_ID = 'gen_ai.conversation.id' as const;

/**
 * Indicates whether the conversation was compacted.
 */
export const ATTR_GEN_AI_CONVERSATION_COMPACTED =
  'gen_ai.conversation.compacted' as const;

/**
 * The data source identifier used by RAG/agent applications.
 *
 * @example H7STPQYOND
 */
export const ATTR_GEN_AI_DATA_SOURCE_ID = 'gen_ai.data_source.id' as const;

/**
 * The unique identifier of the GenAI agent.
 *
 * @example asst_5j66UpCpwteGg4YSxUnt7lPY
 */
export const ATTR_GEN_AI_AGENT_ID = 'gen_ai.agent.id' as const;

/**
 * Human-readable name of the GenAI agent.
 *
 * @example Math Tutor
 */
export const ATTR_GEN_AI_AGENT_NAME = 'gen_ai.agent.name' as const;

/**
 * Free-form description of the GenAI agent.
 *
 * @example Helps with math problems
 */
export const ATTR_GEN_AI_AGENT_DESCRIPTION =
  'gen_ai.agent.description' as const;

/**
 * Version of the GenAI agent.
 *
 * @example 1.0.0
 */
export const ATTR_GEN_AI_AGENT_VERSION = 'gen_ai.agent.version' as const;

/**
 * The name of the tool called.
 *
 * @example get_weather
 */
export const ATTR_GEN_AI_TOOL_NAME = 'gen_ai.tool.name' as const;

/**
 * The description of the tool called.
 */
export const ATTR_GEN_AI_TOOL_DESCRIPTION = 'gen_ai.tool.description' as const;

/**
 * The unique identifier of the tool call.
 *
 * @example call_VSPygqKTWdrhaFErNvMV18Yl
 */
export const ATTR_GEN_AI_TOOL_CALL_ID = 'gen_ai.tool.call.id' as const;

/**
 * The type classification of the tool.
 *
 * @example function
 * @example extension
 * @example datastore
 */
export const ATTR_GEN_AI_TOOL_TYPE = 'gen_ai.tool.type' as const;

/**
 * The parameters passed to the tool call.
 */
export const ATTR_GEN_AI_TOOL_CALL_ARGUMENTS =
  'gen_ai.tool.call.arguments' as const;

/**
 * The result returned by the tool call.
 */
export const ATTR_GEN_AI_TOOL_CALL_RESULT = 'gen_ai.tool.call.result' as const;

/**
 * The transfer mode for an agent-to-agent transfer tool call.
 *
 * @example pass_control
 * @example return_to_caller
 */
export const ATTR_GEN_AI_TRANSFER_MODE = 'gen_ai.transfer.mode' as const;

/**
 * The name of the target agent receiving a transfer.
 */
export const ATTR_GEN_AI_TRANSFER_TARGET_NAME =
  'gen_ai.transfer.target.name' as const;

/**
 * Whether the request was streamed.
 */
export const ATTR_GEN_AI_REQUEST_STREAM = 'gen_ai.request.stream' as const;

/**
 * Stream cursor for resuming streamed responses.
 */
export const ATTR_GEN_AI_REQUEST_STREAM_CURSOR =
  'gen_ai.request.stream_cursor' as const;

/**
 * The reasoning effort or level requested.
 *
 * @example low
 * @example medium
 * @example high
 */
export const ATTR_GEN_AI_REQUEST_REASONING_LEVEL =
  'gen_ai.request.reasoning.level' as const;

/**
 * Lifecycle status of the GenAI response.
 *
 * @example queued
 * @example in_progress
 * @example completed
 * @example incomplete
 * @example failed
 * @example cancelled
 */
export const ATTR_GEN_AI_RESPONSE_STATUS = 'gen_ai.response.status' as const;

/**
 * Time to first chunk in seconds for streaming responses.
 */
export const ATTR_GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK =
  'gen_ai.response.time_to_first_chunk' as const;

/**
 * Human-readable name of the GenAI workflow.
 *
 * @example customer_support_pipeline
 * @deprecated Use {@link ATTR_GEN_AI_AGENT_NAME} with `gen_ai.operation.name = 'invoke_workflow'` instead.
 */
export const ATTR_GEN_AI_WORKFLOW_NAME = 'gen_ai.workflow.name' as const;

/**
 * Documents returned by retrieval.
 */
export const ATTR_GEN_AI_RETRIEVAL_DOCUMENTS =
  'gen_ai.retrieval.documents' as const;

/**
 * Query text submitted to retrieval.
 */
export const ATTR_GEN_AI_RETRIEVAL_QUERY_TEXT =
  'gen_ai.retrieval.query.text' as const;

/**
 * Top k parameter for retrieval.
 */
export const ATTR_GEN_AI_RETRIEVAL_TOP_K = 'gen_ai.retrieval.top_k' as const;

// ============================================================================
// Predefined Constant Values
// ============================================================================

// Operations
export const GEN_AI_OPERATION_NAME_VALUE_CHAT = 'chat' as const;
export const GEN_AI_OPERATION_NAME_VALUE_TEXT_COMPLETION =
  'text_completion' as const;
export const GEN_AI_OPERATION_NAME_VALUE_EMBEDDINGS = 'embeddings' as const;
export const GEN_AI_OPERATION_NAME_VALUE_GENERATE_CONTENT =
  'generate_content' as const;
export const GEN_AI_OPERATION_NAME_VALUE_EXECUTE_TOOL = 'execute_tool' as const;
export const GEN_AI_OPERATION_NAME_VALUE_INVOKE_AGENT = 'invoke_agent' as const;
export const GEN_AI_OPERATION_NAME_VALUE_RETRIEVAL = 'retrieval' as const;
export const GEN_AI_OPERATION_NAME_VALUE_FETCH_RESPONSE =
  'fetch_response' as const;
export const GEN_AI_OPERATION_NAME_VALUE_INVOKE_WORKFLOW =
  'invoke_workflow' as const;
export const GEN_AI_OPERATION_NAME_VALUE_INVOKE_RUNNER =
  'invoke_runner' as const;

// Providers
export const GEN_AI_PROVIDER_NAME_VALUE_OPENAI = 'openai' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_ANTHROPIC = 'anthropic' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_AWS_BEDROCK = 'aws.bedrock' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_GCP_GEN_AI = 'gcp.gen_ai' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_GCP_VERTEX_AI =
  'gcp.vertex_ai' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_GCP_GEMINI = 'gcp.gemini' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_AZURE_AI_OPENAI =
  'azure.ai.openai' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_AZURE_AI_INFERENCE =
  'azure.ai.inference' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_COHERE = 'cohere' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_DEEPSEEK = 'deepseek' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_GROQ = 'groq' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_MISTRAL = 'mistral' as const;
/**
 * @deprecated Use {@link GEN_AI_PROVIDER_NAME_VALUE_MISTRAL} instead.
 */
export const GEN_AI_PROVIDER_NAME_VALUE_MISTRAL_AI = 'mistral_ai' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_MOONSHOT_AI = 'moonshot_ai' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_OLLAMA = 'ollama' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_IBM_WATSONX_AI =
  'ibm.watsonx.ai' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_PERPLEXITY = 'perplexity' as const;
export const GEN_AI_PROVIDER_NAME_VALUE_X_AI = 'x_ai' as const;

// Token Modalities
export const GEN_AI_TOKEN_MODALITY_VALUE_AUDIO = 'audio' as const;
export const GEN_AI_TOKEN_MODALITY_VALUE_IMAGE = 'image' as const;
export const GEN_AI_TOKEN_MODALITY_VALUE_TEXT = 'text' as const;
export const GEN_AI_TOKEN_MODALITY_VALUE_UNKNOWN = 'unknown' as const;

// Finish Reasons
export const GEN_AI_FINISH_REASON_VALUE_STOP = 'stop' as const;
export const GEN_AI_FINISH_REASON_VALUE_LENGTH = 'length' as const;
export const GEN_AI_FINISH_REASON_VALUE_CONTENT_FILTER =
  'content_filter' as const;
export const GEN_AI_FINISH_REASON_VALUE_TOOL_CALL = 'tool_call' as const;
export const GEN_AI_FINISH_REASON_VALUE_COMPACTION = 'compaction' as const;
export const GEN_AI_FINISH_REASON_VALUE_INTERRUPTED = 'interrupted' as const;
export const GEN_AI_FINISH_REASON_VALUE_ERROR = 'error' as const;

// Response Status
export const GEN_AI_RESPONSE_STATUS_VALUE_QUEUED = 'queued' as const;
export const GEN_AI_RESPONSE_STATUS_VALUE_IN_PROGRESS = 'in_progress' as const;
export const GEN_AI_RESPONSE_STATUS_VALUE_COMPLETED = 'completed' as const;
export const GEN_AI_RESPONSE_STATUS_VALUE_INCOMPLETE = 'incomplete' as const;
export const GEN_AI_RESPONSE_STATUS_VALUE_FAILED = 'failed' as const;
export const GEN_AI_RESPONSE_STATUS_VALUE_CANCELLED = 'cancelled' as const;

// Output Types
export const GEN_AI_OUTPUT_TYPE_VALUE_TEXT = 'text' as const;
export const GEN_AI_OUTPUT_TYPE_VALUE_JSON = 'json' as const;
export const GEN_AI_OUTPUT_TYPE_VALUE_IMAGE = 'image' as const;
export const GEN_AI_OUTPUT_TYPE_VALUE_SPEECH = 'speech' as const;

// Tool Types
export const GEN_AI_TOOL_TYPE_VALUE_FUNCTION = 'function' as const;
export const GEN_AI_TOOL_TYPE_VALUE_EXTENSION = 'extension' as const;
export const GEN_AI_TOOL_TYPE_VALUE_DATASTORE = 'datastore' as const;

// Transfer Modes
export const GEN_AI_TRANSFER_MODE_VALUE_PASS_CONTROL = 'pass_control' as const;
export const GEN_AI_TRANSFER_MODE_VALUE_RETURN_TO_CALLER =
  'return_to_caller' as const;

// ============================================================================
// Metrics
// ============================================================================

/**
 * GenAI operation duration for generic client operations.
 *
 * Per semantic conventions, this metric SHOULD NOT be reported for inference,
 * embeddings, execute tool, invoke agent, or retrieval operations; use the
 * operation-specific duration metric instead.
 */
export const METRIC_GEN_AI_CLIENT_OPERATION_DURATION =
  'gen_ai.client.operation.duration' as const;
export const METRIC_GEN_AI_CLIENT_INFERENCE_DURATION =
  'gen_ai.client.inference.duration' as const;
export const METRIC_GEN_AI_CLIENT_EMBEDDINGS_DURATION =
  'gen_ai.client.embeddings.duration' as const;
export const METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS =
  'gen_ai.client.inference.operation.output_tokens' as const;
export const METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS =
  'gen_ai.client.inference.operation.input_tokens' as const;
export const METRIC_GEN_AI_CLIENT_EMBEDDINGS_OPERATION_INPUT_TOKENS =
  'gen_ai.client.embeddings.operation.input_tokens' as const;
export const METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS =
  'gen_ai.client.inference.usage.input_tokens' as const;
export const METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS =
  'gen_ai.client.inference.usage.output_tokens' as const;
export const METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_READ_INPUT_TOKENS =
  'gen_ai.client.inference.usage.cache_read.input_tokens' as const;
export const METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_CACHE_WRITE_INPUT_TOKENS =
  'gen_ai.client.inference.usage.cache_write.input_tokens' as const;
export const METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_REASONING_OUTPUT_TOKENS =
  'gen_ai.client.inference.usage.reasoning.output_tokens' as const;
export const METRIC_GEN_AI_CLIENT_INFERENCE_TIME_TO_FIRST_CHUNK =
  'gen_ai.client.inference.time_to_first_chunk' as const;
export const METRIC_GEN_AI_CLIENT_INFERENCE_TIME_PER_OUTPUT_CHUNK =
  'gen_ai.client.inference.time_per_output_chunk' as const;
/**
 * @deprecated Use {@link METRIC_GEN_AI_INVOKE_AGENT_DURATION} with `gen_ai.operation.name = 'invoke_workflow'` instead.
 */
export const METRIC_GEN_AI_INVOKE_WORKFLOW_DURATION =
  'gen_ai.invoke_workflow.duration' as const;
export const METRIC_GEN_AI_INVOKE_AGENT_DURATION =
  'gen_ai.invoke_agent.duration' as const;
export const METRIC_GEN_AI_INVOKE_AGENT_INFERENCE_CALLS =
  'gen_ai.invoke_agent.inference_calls' as const;
export const METRIC_GEN_AI_INVOKE_AGENT_TOOL_CALLS =
  'gen_ai.invoke_agent.tool_calls' as const;
export const METRIC_GEN_AI_CLIENT_INVOKE_AGENT_DURATION =
  'gen_ai.client.invoke_agent.duration' as const;
export const METRIC_GEN_AI_EXECUTE_TOOL_DURATION =
  'gen_ai.execute_tool.duration' as const;
export const METRIC_GEN_AI_RETRIEVAL_DURATION =
  'gen_ai.retrieval.duration' as const;

// ============================================================================
// Events
// ============================================================================

export const EVENT_GEN_AI_CLIENT_INFERENCE_OPERATION_DETAILS =
  'gen_ai.client.inference.operation.details' as const;
export const EVENT_GEN_AI_CLIENT_OPERATION_EXCEPTION =
  'gen_ai.client.operation.exception' as const;
export const EVENT_GEN_AI_INVOKE_AGENT_EXCEPTION =
  'gen_ai.invoke_agent.exception' as const;
export const EVENT_GEN_AI_CLIENT_INVOKE_AGENT_EXCEPTION =
  'gen_ai.client.invoke_agent.exception' as const;

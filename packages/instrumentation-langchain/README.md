# OpenTelemetry LangChain Instrumentation for Node.js

[![NPM Published Version][npm-img]][npm-url]
[![Apache License][license-image]][license-image]

This module provides automatic instrumentation for local agent invocations in
[`langchain`](https://www.npmjs.com/package/langchain), composed workflows and tool execution in
[`@langchain/core`](https://www.npmjs.com/package/@langchain/core), and application-defined
workflows in [`@langchain/langgraph`](https://www.npmjs.com/package/@langchain/langgraph).

Compatible with OpenTelemetry JS API and SDK `1.0+`.

## Installation

```bash
npm install --save @opentelemetry/instrumentation-langchain
```

## Supported Versions

- [`langchain`](https://www.npmjs.com/package/langchain) versions `>=1.0.0 <2` for `createAgent().invoke()`
- [`@langchain/core`](https://www.npmjs.com/package/@langchain/core) versions `>=1.0.0 <2`
- [`@langchain/langgraph`](https://www.npmjs.com/package/@langchain/langgraph) versions `>=1.0.0 <2`,
  with a Core version satisfying the graph SDK's peer dependencies.

## Usage

```js
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { LangChainInstrumentation } = require('@opentelemetry/instrumentation-langchain');

const sdk = new NodeSDK({
  instrumentations: [
    new LangChainInstrumentation({
      // Optional: set captureContent to 'span_only' or 'no_content' to override
      // OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT for this instrumentation.
    }),
  ],
});
sdk.start();
process.once('beforeExit', async () => { await sdk.shutdown(); });
```

Load the instrumentation before importing LangChain. CommonJS and ESM copies of
the supported modules are patched independently. ESM applications also need
the OpenTelemetry instrumentation loader, as described in the
[`@opentelemetry/instrumentation` documentation](https://github.com/open-telemetry/opentelemetry-js/blob/main/experimental/packages/opentelemetry-instrumentation/README.md).

After SDK initialization, a composed workflow creates an INTERNAL span:

```js
const { RunnableLambda, RunnableSequence } = require('@langchain/core/runnables');

const greeting = RunnableSequence.from([
  RunnableLambda.from(input => input.toUpperCase()),
  RunnableLambda.from(input => `${input}!`),
]).withConfig({ runName: 'greeting' });

// Creates "invoke_workflow greeting"; returns "HELLO!" unchanged.
await greeting.invoke('hello', { configurable: { thread_id: 'conversation-1' } });
```

## Instrumented operations

`RunnableSequence.invoke` and `RunnableMap.invoke` create `invoke_workflow`
spans. `RunnableSequence.batch` creates one span around its optimized batch
implementation; `RunnableMap.batch` delegates to independently traced invocations
for each input. Nested and recursive composed workflows remain distinct spans.
Standalone lambdas, prompts, parsers and model calls are not patched.
Batch output is normalized one result at a time, in result order: generated
strings are assistant messages, while explicit SDK roles and nested message
histories retain their roles. Input string-message shorthand remains user content.

The sequence/map layer does **not** instrument `stream` or `transform`, agents
or retrieval. Internal graph adapter sequences are excluded.
Sequence/map streaming retains its original behavior without workflow stream telemetry.
Provider inference remains the responsibility of provider-specific instrumentation.
Workflows emit spans and the `gen_ai.invoke_agent.duration` histogram in
seconds, not `gen_ai.client.*` metrics or content events. Each completed
instrumented operation records one duration, with
`gen_ai.operation.name=invoke_workflow`, `gen_ai.agent.name` when available,
and `error.type` on failure. The histogram uses the recommended invocation
boundaries from 0.1 seconds to 24 hours. Prompt/completion content and
conversation IDs are not included in metric attributes.

Span names use the effective SDK `runName`, falling back to the runnable's
explicit `name`. Only non-blank strings are used. The instrumentation does not
call `getName()`. If neither name is available, the span name is `invoke_workflow`
and `gen_ai.agent.name` is omitted. Otherwise, the span name is
`invoke_workflow {name}` and `gen_ai.agent.name` contains that same name.
When no native callback manager exists, LangChain can propagate a parent's
`runName` to nested workflows, overriding their own names or `withConfig` defaults.
Their spans may therefore share a name, but remain distinct spans with the same
parent-child relationships. This instrumentation preserves that SDK behavior
rather than creating callback managers to change name propagation.
`gen_ai.conversation.id` uses the first non-empty string from
`configurable.thread_id`, `configurable.session_id`,
`configurable.conversation_id`, `metadata.session_id`, `metadata.thread_id`,
then `metadata.conversation_id`. Arbitrary metadata is never copied.
The SDK applies `withConfig` defaults before the instrumented invocation;
per-input batch configurations are left unchanged, without inventing one shared
conversation ID or name for the entire batch.
Configuration observation reads only own data properties. Accessor-backed
`runName`, `metadata`, `configurable` and conversation aliases are omitted with
content-free diagnostics, without invoking getters or changing SDK options.

### Tool execution

Tool execution uses the donated OpenInference package's callback-manager
integration and tool start/end/error lifecycle. The callbacks delegate to
`@opentelemetry/genai-util`'s `TelemetryHandler.startTool`, `setResult`, `stop`
and `fail` APIs for spans, attributes, content capture and duration metrics.
Only SDK value normalization, callback registration, parentage and context
propagation remain LangChain-specific. This adds `INTERNAL`
`execute_tool {name}` spans for SDK tool callbacks, including `tool`,
`DynamicTool` and `DynamicStructuredTool`. The concrete `_call` implementation,
including custom tool subclasses, runs with the tool span active so spans created
inside the tool nest beneath it across asynchronous work. The execution wrapper
does not replace returned Promises or results; callbacks still own the span
lifecycle.

```js
const { tool } = require('@langchain/core/tools');

const echo = tool(async value => value, {
  name: 'echo',
  description: 'Return the supplied text',
});
await echo.invoke('hello');
```

The tool name uses the callback's serialized name when available, otherwise its
run name, then its serialized class ID. Descriptions are included only when
the callback exposes them. Known dynamic function tools include
`gen_ai.tool.type=function`. Tool-call IDs come from the start callback, or
from the final ToolMessage on early 1.x releases. Available IDs and the first non-empty
`metadata.session_id`, `metadata.thread_id` or `metadata.conversation_id` are
recorded without copying arbitrary metadata.

`captureContent: 'span_only'` also enables `gen_ai.tool.call.arguments`
and `gen_ai.tool.call.result`. Argument strings are JSON-decoded when possible,
preserving scalar and array types inside `{"input": value}`. Plain-text arguments
retain their text. JSON-object result strings are decoded, while other result
strings remain strings. Non-object results are wrapped as `{"output": value}`
to satisfy the official object schemas. SDK result objects, including ToolMessage
envelopes, retain their serialized structure. The object-shape check is applied after
`toJSON`, so dates and other scalar or array serializations are wrapped too.
Failed executions omit results.

Each tracked tool end/error callback records `gen_ai.execute_tool.duration`
in seconds, matching its span duration. Metric attributes contain the tool
name, known type and error type, never arguments, results or conversation IDs.
No tool events or provider inference metrics are added.

Callback managers are ensured only for tool calls. Non-tool runnables keep the
SDK's no-callback path when no callbacks or tracing are configured.

Tool span parentage follows the incoming OpenTelemetry context and inherited
parent invocation identity, with parent-run-ID lookup as a fallback. An inert
callback marker preserves that identity through `getChild()` and manager copies,
so overlapping runs with the same ID keep their children attached to the correct
span. Completed or skipped parent identities do not resolve to a replacement run
with the same ID. Completion callbacks are not inherited. Existing callbacks and
callback collections are preserved. Configuration changes and disablement do
not abandon operations that already emitted a tool-start callback.
Each run's telemetry state is local to its callbacks, with parent identities
linked through a `WeakMap`. Shared bookkeeping is limited to run-ID lookups and
the pending-run count.
Tool diagnostics use the selected instrumentation instance's logger.
In-flight tool operations keep that logger even if the instance is disabled.

This migration follows the SDK callback boundary. Validation failures before
tool-start do not create spans, and completion requires a tool-end/error
notification. It does not add a cancellation protocol or iterator observation
to compensate for missing SDK notifications. Pending tool state is capped at
1,000 runs across CJS/ESM copies and instrumentation instances. At capacity,
new tool runs execute normally but do not start tool spans or record tool
duration metrics, and a content-free warning is logged. Already tracked runs
keep their spans and record their actual completion, including results or
errors and duration metrics. Tracking resumes for new runs when an observed
end/error callback frees a slot. Missing completion callbacks continue to occupy
slots, so tracing new tool runs remains paused if all 1,000 slots stay occupied.
Each invocation has its own callback-local state, so completion callbacks for
skipped runs are ignored even if their run IDs or callback managers are reused.
Runnable `.asTool()` adapters
that emit only chain callbacks do not gain tool spans from this slice.

### Local agent invocation

`createAgent(...).invoke(state, config)` creates one `INTERNAL` `invoke_agent`
span, named `invoke_agent {name}` when the agent has a name. Like the
[donated LangChain tracer](https://github.com/open-telemetry/donation-openinference/blob/6cdd644d79fccf50aedcb614187f924ddfcafb7b/js/packages/openinference-instrumentation-langchain/src/tracer.ts),
this observes SDK start, end, and error callbacks. Only callbacks for the
agent's own graph run drive its span. Tool calls nest beneath it, and provider
instrumentation remains responsible for model calls.

When `createAgent` is given a description, the span records it as
`gen_ai.agent.description` even when message capture is off. The system prompt
is not used as a fallback.

With `captureContent: 'span_only'`, the span records messages explicitly
passed in `state.messages`. It records the final assistant message only when
the same message was observed in a model completion callback for that run.
Custom state fields, retained replies, and unverified output are omitted. No message
content is captured by default. The shared `genai-util` local agent handler
records the span and `gen_ai.invoke_agent.duration`. This requires the
workspace build of `genai-util` containing `TelemetryHandler.startLocalAgent`,
which is not in the published `0.5.0` release.

Agent streaming, prebuilt `createReactAgent`, token aggregation, and failures
before the graph start callback are not instrumented by this integration.

### LangGraph workflows

Application-defined compiled graphs create `INTERNAL` `invoke_workflow` spans
for SDK chain start/end/error callbacks. This migrates the graph run lifecycle
observed by the donated
[LangChain tracer](https://github.com/open-telemetry/donation-openinference/blob/6cdd644d79fccf50aedcb614187f924ddfcafb7b/js/packages/openinference-instrumentation-langchain/src/tracer.ts),
without tracing every internal chain as a workflow.

```js
const { Annotation, StateGraph, START, END } = require('@langchain/langgraph');

const State = Annotation.Root({ messages: Annotation() });
const graph = new StateGraph(State)
  .addNode('step', state => state)
  .addEdge(START, 'step')
  .addEdge('step', END)
  .compile({ name: 'support' });

await graph.invoke({ messages: [['user', 'hello']] });
```

`invoke`, per-input `batch`, and consumed `stream`/`streamEvents` operations use
the same callback-owned lifecycle. The `stream` entry point registers callbacks
on invocation-local manager copies. Returned Promises and stream objects are
not replaced or consumed by the instrumentation. Event streaming is observed
when the SDK delegates to `stream`, after it has combined configured callbacks.
This preserves user callback notifications without creating a second span.
Implicit node configuration is read through the SDK's `getConfig`, so nested
calls retain inherited callbacks. If callback/run-name configuration cannot be
inspected without invoking accessors, that entry point is left unchanged and a
diagnostic is emitted.

Only application graph boundaries are reported, including nested subgraphs.
Internal node/writer sequences and graphs created by `createAgent` or
`createReactAgent` are not reported as workflows. Only the public `createAgent`
invocation described above is reported as an agent. Factory tracking identifies
these objects rather than guessing from names.

Prebuilt `createReactAgent` model pipelines and inline agent-name adapters are
also excluded. The private model node is tracked only while constructing its
SDK-owned pipelines, not while binding or selecting user models or executing
the resulting pipelines. Application workflows in prompts, model setup, model
execution, and callbacks remain eligible for tracing. Ownership tracking stays
active while instrumentation is disabled so cached pipelines are still recognized
after re-enabling.

Names come from the invocation's `runName`, configured defaults, or the graph's
explicit compile-time name. Without an application name, the span is
`invoke_workflow` and `gen_ai.agent.name` is omitted. The existing
invocation duration histogram and error handling are reused. Graph runs do not
add inference metrics, usage aggregation, or another telemetry framework.

With content capture enabled, the final SDK callback inputs and outputs are
normalized by the existing message adapter. Message state is supported, but
arbitrary graph state, checkpoint metadata and configuration are not serialized
into invented attributes. Conversation IDs use the SDK callback metadata.
Content remains disabled by default.

Graph invocations preserve the active workflow, tool, or application span as
their immediate parent. When no active span is available, inherited callback
markers preserve graph/tool parentage without relying on unique run IDs.
Context-only hooks around graph node execution and internal sequences
keep nested tools and application spans under the graph across asynchronous
work. Re-entering the same graph invocation preserves any active child span,
rather than resetting its descendants to the graph span. Existing user
callbacks are preserved, and in-flight runs retain their
original telemetry configuration.

Completion follows SDK notifications, as in the donation. A stream that is
abandoned or terminated without an end/error callback does not gain a synthetic
completion. No iterator observer, cancellation cascade, checkpoint/resume
telemetry, or native Web Stream reader/pipe interception is added.

## Configuration Options

| Option                  | Type      | Default | Description                            |
|-------------------------|-----------|---------|----------------------------------------|
| `captureContent` | `'span_only' \| 'no_content'` | `'no_content'` | Override content capture for this instrumentation (`'span_only'` or `'no_content'`). Omit to inherit `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`. |

When `captureContent` is omitted (or cleared via `setConfig({})`),
`OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT=SPAN_ONLY|NO_CONTENT` is evaluated
dynamically for new invocations via `@opentelemetry/genai-util` (trimmed and
case-insensitive, defaulting to `'no_content'` when unset or blank). Explicitly
setting `captureContent` in the constructor or `setConfig` overrides the
environment variable for this instrumentation.

Only `'span_only'` and `'no_content'` are supported. Booleans, boolean-like
strings (`true`/`false`), legacy aliases (`none`/`span`), and other invalid
values produce content-free warnings and disable capture, even when the
environment variable is set to `'SPAN_ONLY'`. Content can contain sensitive
data; enable capture deliberately.

Workflow spans use the standard OpenTelemetry tracer, span and context APIs
directly, with the instrumentation-owned tracer (including `setTracerProvider`).
Config/provider updates apply to future invocations. In-flight invocations finish
with their original span, content setting and duration histogram. Disabling
instrumentation does not abandon in-flight spans or duration recordings.
`setMeterProvider` configures the provider used for workflow and tool duration
metrics. Tool invocations use the same configured providers through the shared
GenAI telemetry handler, with its GenAI schema URL.

Multiple instrumentation instances share one workflow wrapper per method.
The most recently enabled instance supplies configuration and providers, without
duplicating telemetry. Disabling it falls back to another enabled instance.
Original methods are restored only after the last instance is disabled, without
removing wrappers installed by other code. If an outer wrapper prevents cleanup,
the inactive workflow wrapper restores the original method on its next call
after the outer wrapper is removed.

Internal-adapter tracking hooks remain installed while disabled so adapters
created during that time can still be recognized after re-enabling. These hooks
do not emit telemetry and wrap the current method without removing wrappers
installed by other code.

Agent config tracking also stays installed because LangChain can copy
`mergeConfigs` when it loads. The hook uses the merged config's identity to
recognize the agent's own graph call. It does not emit the config as telemetry.

The existing workflow implementation remains unchanged. Its adoption of a
shared workflow API is deferred until that API is ready.

Failed operations record `error.type` (the error name, or `_OTHER`) and ERROR
status, but never the original error message, stack or exception event, even
when content capture is enabled. SDK errors and returned objects/Promises are
preserved. Extraction failures produce content-free diagnostics and do not
replace application results or failures.

## Content adapters

The internal content adapter normalizes LangChain messages and prompt values
into role/part arrays for the input and output message attributes. It preserves message
roles, tuple and string-array inputs, tool/function-call envelopes, server-tool
result IDs, reasoning, multimodal content, and unknown provider-specific parts.
Inline image data URLs and SDK multimedia `base64` fields are validated locally
and decoded into raw `Uint8Array` blob content. A local JSON serializer encodes those
bytes as base64 for input and output message attributes. Valid padded and
unpadded inputs preserve the same bytes, not their original encoded spelling.
Invalid encoding (including malformed padding or nonzero unused pad bits) is
omitted with content-free diagnostics; other valid parts remain intact.
Raw binary blob views retain their exact byte range. Unknown provider-specific
parts remain unchanged, but invalid standardized blobs cannot bypass validation
through that fallback.
Base64 validation is a linear, constant-space scan without a regexp stack or an
instrumentation-imposed payload-size cap.

`parseInputMessages` and `parseOutputMessages` return structured models for
instrumentation code. The internal `messages` wrapper serializes those arrays
and diagnoses normalization or serialization failures without logging their
contents.

These adapters are not a public LangChain instrumentation API. The workflow
lifecycle uses them only when content capture is enabled.

## Collector regression tests

After building this package and its workspace dependencies, run the opt-in
workflow-only regression harness with Docker available:

```bash
npm run test:collector --workspace @opentelemetry/instrumentation-langchain
```

The harness starts the official Collector Contrib 0.161.0 image pinned by digest
in `test/collector/run.cjs`, exports through OTLP/gRPC, and asserts the actual
Collector file output. It checks configuration getter behavior against disabled
instrumentation, canonical capture modes, invalid/boolean-like settings and
environment precedence, batch roles/order, privacy, errors, active context, and complete
4 MiB synthetic image bytes plus sibling text through both base64 fields and
data URLs. No provider requests are made.

Only loopback ephemeral ports are published. The Collector receiver sets
`max_recv_msg_size_mib: 64`: two full base64 message attributes exceed the default
4 MiB receive limit. Span attributes are not truncated to fit transport limits.
Cases flush serially to avoid the exporter's concurrent-request limit.

Set `OTEL_LANGCHAIN_COLLECTOR_ARTIFACTS` to an existing directory to select the
evidence parent; otherwise the OS temporary directory is used. Each run creates
its own subdirectory. On success, only a concise receipt and Collector logs are
retained; full payload/config files are removed. Failures retain evidence for
diagnosis. The harness stops and removes only its own container on either path.
This is scoped regression proof, not the later full migration conformance suite.

## Semantic Conventions

This package uses the experimental GenAI conventions
`gen_ai.operation.name`, `gen_ai.agent.name`, `gen_ai.conversation.id`,
`gen_ai.input.messages`, `gen_ai.output.messages`, and
`gen_ai.invoke_agent.duration`. Their exact provenance is pinned in this
package's `src/semconv.ts`. Stable `error.type` is imported from
`@opentelemetry/semantic-conventions`.

Composed workflows and application-defined graphs follow the
`gen_ai.invoke_agent.internal` span convention, while keeping
`gen_ai.operation.name=invoke_workflow` and `INTERNAL` span kind.
This replaces `gen_ai.workflow.name` and `gen_ai.invoke_workflow.duration`
with `gen_ai.agent.name` and `gen_ai.invoke_agent.duration`.
Span names, instrumented operations, and content-capture behavior are unchanged.

Tool spans additionally use `gen_ai.tool.name`, `gen_ai.tool.description`,
`gen_ai.tool.type`, `gen_ai.tool.call.id`, `gen_ai.tool.call.arguments`,
`gen_ai.tool.call.result`, and `gen_ai.execute_tool.duration`. These are emitted
by `@opentelemetry/genai-util`. The late ToolMessage call-ID mapping also uses
that package's shared `ATTR_GEN_AI_TOOL_CALL_ID` constant.

### Tool, graph, and agent conformance

The tool, graph, and agent scenarios use the upstream
[semantic-conventions-conformance runner](https://github.com/open-telemetry/semantic-conventions-conformance/tree/main/tools/gen-ai/runner),
not a package-specific validation framework. Install that runner and its
pinned Weaver executable, build this package, then run:

```bash
npm run test:conformance --workspace @opentelemetry/instrumentation-langchain
```

The scenario registry is pinned in `test/conformance/conformance.yaml`.
The scenarios execute real offline tools, graphs, and agents and export spans and metrics through
OTLP/gRPC to Weaver. They cover capture disabled, capture enabled and execution
failure, graph streaming, and tool results whose JSON serialization is not an object. Reports are
written under the package's ignored `coverage` directory.
Tool spans and metrics include the shared handler's schema URL, so no missing
schema-URL exception is needed for tools. Graph scenarios reuse the existing
workflow tracer/meter, which lack a schema URL. Each graph scenario declares
that specific expected violation under the
[migration tracking issue](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3668).
Graph scenarios explicitly classify workflows as `gen_ai.invoke_agent.internal`.
They also declare the runner's outdated workflow span-name check as an expected
violation, scoped to its use of the retired `gen_ai.workflow.name` attribute.
Regression tests assert the correct names with `gen_ai.agent.name`.
These compatibility declarations can be removed once the upstream runner
adopts the merged invocation conventions. Upstream policies and tool expectations
are unchanged.
No provider requests or Docker containers are needed.

## Useful links

- For more information on OpenTelemetry, visit: <https://opentelemetry.io/>
- For more about OpenTelemetry JavaScript: <https://github.com/open-telemetry/opentelemetry-js>
- For help or feedback on this project, join us in [GitHub Discussions][discussions-url]

## License

Apache 2.0 - See [LICENSE][license-url] for more information.

[discussions-url]: https://github.com/open-telemetry/opentelemetry-js/discussions
[license-url]: https://github.com/open-telemetry/opentelemetry-js-contrib/blob/main/LICENSE
[license-image]: https://img.shields.io/badge/license-Apache_2.0-green.svg?style=flat
[npm-url]: https://www.npmjs.com/package/@opentelemetry/instrumentation-langchain
[npm-img]: https://img.shields.io/npm/v/%40opentelemetry%2Finstrumentation-langchain.svg

# Changelog

## [0.8.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/genai-util-v0.7.0...genai-util-v0.8.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* **instrumentation-aws-sdk:** build bedrock-runtime extension on genai-util ([#3892](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3892))
* **genai-util:** add transfer support, tool/agent setters, and gate tool definitions on span_only ([#3942](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3942))

### Features

* **genai-util:** add transfer support, tool/agent setters, and gate tool definitions on span_only ([#3942](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3942)) ([d51cce7](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d51cce7882b016887981b9b299da7052469996d1))
* **instrumentation-aws-sdk:** build bedrock-runtime extension on genai-util ([#3892](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3892)) ([dc9abf6](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/dc9abf6567fe30858707142231ca2c8ba65a6340))


### Bug Fixes

* **genai-util:** default streaming finish_reasons to error only once the stream is observed ([#3917](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3917)) ([394230f](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/394230fb9fe48d8ff192d1bec3e044436a64bc8f))

## [0.7.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/genai-util-v0.6.1...genai-util-v0.7.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* align GenAI content capture env var and config with semconv ([#3989](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3989))
* **instrumentation-openai:** use genai-util for OpenAI telemetry ([#3934](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3934))
* **genai-util:** align metrics and schema URL with GenAI semconv ([#3978](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3978))

### Features

* align GenAI content capture env var and config with semconv ([#3989](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3989)) ([b9db779](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/b9db7799745d88ece7f0707e73b31d6ef9426a85))
* **instrumentation-openai:** use genai-util for OpenAI telemetry ([#3934](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3934)) ([1d21fa2](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/1d21fa2ac4fcfe437b63e6944e7495ceeb0c41cc))


### Bug Fixes

* **genai-util:** align metrics and schema URL with GenAI semconv ([#3978](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3978)) ([628600e](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/628600ee97d53c43aea10d40a449c87a833fb84c))

## [0.6.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/genai-util-v0.6.0...genai-util-v0.6.1) (2026-12-03)


### Bug Fixes

* force new release PR ([#3958](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3958)) ([5162dd4](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5162dd49b61417f248effb352ac61b2c216ffee8))

## [0.6.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/genai-util-v0.5.0...genai-util-v0.6.0) (2026-12-02)


### Features

* **genai-util:** export invocation types, data types, and semconv constants ([#3930](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3930)) ([3813185](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/38131858e82e950da3fa93206c3fdd6648e58154))
* **genai-util:** expose agent invocation APIs on TelemetryHandler ([#3896](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3896)) ([f3bac90](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/f3bac90b785971132bc453170384e878abaff6ff))

## [0.5.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/genai-util-v0.4.0...genai-util-v0.5.0) (2026-11-05)


### Features

* **genai-util:** add async stream telemetry wrapper ([#3831](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3831)) ([b6d9900](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/b6d9900ce36a226ff0c14d774294b147fe5ca00d))
* **instrumentation-langchain:** migrate donated tool execution ([#3821](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3821)) ([d50fe94](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d50fe94e39a1ab16e8a0e2a2f95344c4488e814a))


### Bug Fixes

* align peer-api range with package dependency peer-api ranges ([#3883](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3883)) ([7401ffa](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7401ffacd867de521577b681a8bdd2ac0d45b353))

## [0.4.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/genai-util-v0.3.0...genai-util-v0.4.0) (2026-10-20)


### ⚠ BREAKING CHANGES

* bump versions to SDK 3.0/API 1.10.0 ([#3839](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3839))
* raise minimum supported Node.js to 22.15.0, dropping 18 and 20 support ([#3847](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3847))

### Miscellaneous Chores

* bump versions to SDK 3.0/API 1.10.0 ([#3839](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3839)) ([cfdbfcc](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/cfdbfcc67f724eee24feedd8d930104cc587deb3))
* raise minimum supported Node.js to 22.15.0, dropping 18 and 20 support ([#3847](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3847)) ([79dc211](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/79dc2114b5a819d8b541c0744e5f49abde8f9b8c))

## [0.3.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/genai-util-v0.2.0...genai-util-v0.3.0) (2026-10-15)


### Features

* **genai-util:** add support for core invocations ([#3762](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3762)) ([fe18c40](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/fe18c40b42aaed5707acaa2eb4af75a3e5d2a4bb))

## [0.2.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/genai-util-v0.1.0...genai-util-v0.2.0) (2026-10-06)


### Features

* **genai-util:** accept structured InvocationError in fail() ([#3772](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3772)) ([d666b7d](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d666b7de6bb6e0b366087c97990d498bf4738457))
* **genai-util:** add base invocation lifecycle and TelemetryHandler ([#3757](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3757)) ([999f622](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/999f622818d1ea78b53bc8096768796155ea1110))
* **genai-util:** add GenAI metric helpers and histograms ([#3712](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3712)) ([ef0c42d](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/ef0c42d5e59ace067d9548c398c4010c3285e8e3))
* **genai-util:** scaffold package, types, semconv and core utils ([#3709](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3709)) ([bf0af15](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/bf0af15ea83614aaf46697f918b62c37ed5d2390))

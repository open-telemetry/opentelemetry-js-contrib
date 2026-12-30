# Changelog

## [0.3.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-beeai-v0.2.0...instrumentation-beeai-v0.3.0) (2026-12-30)


### Features

* **instrumentation-beeai:** support beeai-framework &gt;=0.1.33 &lt;0.2 ([#3996](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3996)) ([cce443f](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/cce443f26893d65de894326168652e5f2c8b8b1b))


### Bug Fixes

* **instrumentation-beeai:** record gen_ai.response.finish_reasons on invoke_agent spans ([#4021](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/4021)) ([a3ef7c4](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/a3ef7c4b037405ee80a1a3a93b808d3e0a7a0621))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/genai-util bumped from ^0.7.0 to ^0.8.0

## [0.2.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-beeai-v0.1.0...instrumentation-beeai-v0.2.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* align GenAI content capture env var and config with semconv ([#3989](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3989))

### Features

* align GenAI content capture env var and config with semconv ([#3989](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3989)) ([b9db779](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/b9db7799745d88ece7f0707e73b31d6ef9426a85))
* **deps:** update deps matching '@opentelemetry/*' ([#4032](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/4032)) ([55b31a5](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/55b31a52510f749dc0c459814324f448084ee929))
* **instrumentation-beeai:** add BeeAI framework instrumentation ([#3928](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3928)) ([813477c](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/813477c9a07a8ff9b4e40ad4101feeb3e534999e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/genai-util bumped from ^0.6.1 to ^0.7.0
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.73.1 to ^0.74.0

## Changelog

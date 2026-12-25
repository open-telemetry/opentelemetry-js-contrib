<!-- markdownlint-disable MD007 MD034 -->
# Changelog

## [0.25.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.25.0...instrumentation-openai-v0.25.1) (2026-12-25)


### Bug Fixes

* **genai-util:** default streaming finish_reasons to error only once the stream is observed ([#3917](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3917)) ([394230f](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/394230fb9fe48d8ff192d1bec3e044436a64bc8f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/genai-util bumped from ^0.7.0 to ^0.7.1

## [0.25.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.24.1...instrumentation-openai-v0.25.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* align GenAI content capture env var and config with semconv ([#3989](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3989))
* **instrumentation-openai:** use genai-util for OpenAI telemetry ([#3934](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3934))

### Features

* align GenAI content capture env var and config with semconv ([#3989](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3989)) ([b9db779](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/b9db7799745d88ece7f0707e73b31d6ef9426a85))
* **deps:** update deps matching '@opentelemetry/*' ([#4032](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/4032)) ([55b31a5](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/55b31a52510f749dc0c459814324f448084ee929))
* **instrumentation-openai:** use genai-util for OpenAI telemetry ([#3934](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3934)) ([1d21fa2](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/1d21fa2ac4fcfe437b63e6944e7495ceeb0c41cc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/genai-util bumped from ^0.6.0 to ^0.7.0
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.73.1 to ^0.74.0

## [0.24.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.24.0...instrumentation-openai-v0.24.1) (2026-12-03)


### Bug Fixes

* force new release PR ([#3958](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3958)) ([5162dd4](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5162dd49b61417f248effb352ac61b2c216ffee8))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.73.0 to ^0.73.1

## [0.24.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.23.0...instrumentation-openai-v0.24.0) (2026-12-02)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3954](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3954)) ([880fbd1](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/880fbd149b6a50425bb9751fa03647481563605c))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.72.0 to ^0.73.0

## [0.23.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.22.0...instrumentation-openai-v0.23.0) (2026-11-05)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3884](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3884)) ([a869573](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/a8695736b5c93aec499c75124b4a2a8e2f349dd0))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.71.0 to ^0.72.0

## [0.22.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.21.0...instrumentation-openai-v0.22.0) (2026-10-20)


### ⚠ BREAKING CHANGES

* bump versions to SDK 3.0/API 1.10.0 ([#3839](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3839))
* raise minimum supported Node.js to 22.15.0, dropping 18 and 20 support ([#3847](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3847))

### Miscellaneous Chores

* bump versions to SDK 3.0/API 1.10.0 ([#3839](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3839)) ([cfdbfcc](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/cfdbfcc67f724eee24feedd8d930104cc587deb3))
* raise minimum supported Node.js to 22.15.0, dropping 18 and 20 support ([#3847](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3847)) ([79dc211](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/79dc2114b5a819d8b541c0744e5f49abde8f9b8c))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.70.0 to ^0.71.0

## [0.21.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.20.0...instrumentation-openai-v0.21.0) (2026-10-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3804](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3804)) ([36fcb9c](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/36fcb9cd8f83e0a1c1fdc0fbff795612215b10b7))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.69.0 to ^0.70.0

## [0.20.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.19.0...instrumentation-openai-v0.20.0) (2026-08-31)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3716](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3716)) ([015582a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/015582a5b839b942c7a6a0aa8a60d1665b16663f))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.68.0 to ^0.69.0

## [0.19.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.18.0...instrumentation-openai-v0.19.0) (2026-07-23)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3629](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3629)) ([466d5de](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/466d5def474cf251217881322ed4db13fad96b86))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.67.0 to ^0.68.0

## [0.18.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.17.0...instrumentation-openai-v0.18.0) (2026-07-03)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3593](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3593)) ([6dfb532](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/6dfb532ac16889c2f8656f2d9132a290e68cb570))
* **instrumentation-openai:** support Responses API ([#3194](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3194)) ([ace2461](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/ace24616169799942a4cdb904ca1b2e878da3394))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.66.0 to ^0.67.0

## [0.17.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.16.0...instrumentation-openai-v0.17.0) (2026-06-11)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3567](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3567)) ([bd569b5](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/bd569b54fbdbf4e7bb915c43ff7c6e88ab451738))


### Bug Fixes

* **instrumentation-openai:** guard stream iterator against chunks missing a choices array ([#3555](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3555)) ([683da10](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/683da10ad170d29e962c87d12c8fc71bcb0115c6))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.65.0 to ^0.66.0

## [0.16.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.15.0...instrumentation-openai-v0.16.0) (2026-05-13)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3523](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3523)) ([e26a90a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e26a90af6e2fb4666b22388b770add7a60140c9b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.64.0 to ^0.65.0

## [0.15.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.14.0...instrumentation-openai-v0.15.0) (2026-05-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3507](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3507)) ([e1ef3d1](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e1ef3d1b14f177afd738f1c967018c1dc6fc900e))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.63.0 to ^0.64.0

## [0.14.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.13.0...instrumentation-openai-v0.14.0) (2026-04-29)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3497](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3497)) ([a91133a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/a91133aa0aac9486eda26f3338d7673851b8bd69))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.62.0 to ^0.63.0

## [0.13.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.12.0...instrumentation-openai-v0.13.0) (2026-04-17)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3479](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3479)) ([8891261](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/8891261cb590efcb661bd9f8afec4d1adf885ad8))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.61.0 to ^0.62.0

## [0.12.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.11.0...instrumentation-openai-v0.12.0) (2026-03-25)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3450](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3450)) ([c8df394](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/c8df394f02d68ae48a79a50258682c09dac13b8b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.60.0 to ^0.61.0

## [0.11.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.10.0...instrumentation-openai-v0.11.0) (2026-03-04)


### Features

* **deps:** update deps matching "@opentelemetry/*" ([#3411](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3411)) ([7f4b776](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7f4b776abbe22aa38d2e9f36c22aa293a9e31687))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.59.0 to ^0.60.0

## [0.10.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.9.0...instrumentation-openai-v0.10.0) (2026-02-16)


### Features

* **deps:** update deps matching "@opentelemetry/*" ([#3383](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3383)) ([d3ac785](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d3ac7851d69d0781c2c631012937a73998b744e1))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.58.0 to ^0.59.0

## [0.9.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.8.0...instrumentation-openai-v0.9.0) (2026-01-21)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3353](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3353)) ([a56bbdc](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/a56bbdc34a5015b0a5fdcb7522f168cfc90ba95c))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.57.0 to ^0.58.0

## [0.8.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.7.1...instrumentation-openai-v0.8.0) (2026-01-14)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3332](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3332)) ([925a150](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/925a1501ce0d082c6845d36e7c964e625ee3de0c))
* **deps:** update deps matching '@opentelemetry/*' ([#3340](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3340)) ([2954943](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/29549434e7204b03d58635eb20352efee0e797d4))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.56.0 to ^0.57.0

## [0.7.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.7.0...instrumentation-openai-v0.7.1) (2025-12-17)


### Bug Fixes

* **instrumentation-openai:** fix crash when user uses .withResponse() with streaming chat completion ([#3295](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3295)) ([bd70c2b](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/bd70c2b7bd167f114470d98191d091d3a42e6ad3)), closes [#3286](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3286)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.55.0 to ^0.56.0

## [0.7.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.6.0...instrumentation-openai-v0.7.0) (2025-11-24)


### ⚠ BREAKING CHANGES

* **instrumentation-openai:** add missing access modifiers to private methods ([#3242](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3242))

### Bug Fixes

* **instrumentation-openai:** add missing access modifiers to private methods ([#3242](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3242)) ([29e294a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/29e294ae9e1fa9f498f9cd733b80efdf13f9cd9f))

## [0.6.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.5.0...instrumentation-openai-v0.6.0) (2025-11-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3210](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3210)) ([2d675d3](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/2d675d368a1b8df0599bc5f6462db535a225c0b6))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.54.0 to ^0.55.0

## [0.5.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.4.0...instrumentation-openai-v0.5.0) (2025-10-21)


### Features

* **auto-instrumentations-node:** add OpenAI instrumentation  ([#3164](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3164)) ([d2b090e](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d2b090e7f28a29ade7309022d52c84672d8be430))
* **deps:** update deps matching '@opentelemetry/*' ([#3187](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3187)) ([ab96334](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/ab9633455794de79964e60775c804791d19259bc))
* **instrumentation-openai:** add support for instrumenting openai@6 ([#3165](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3165)) ([7ffc32f](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7ffc32fca05b9cc555828c73d201537375b96b7a))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.53.0 to ^0.54.0

## [0.4.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.3.3...instrumentation-openai-v0.4.0) (2025-10-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3145](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3145)) ([704c716](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/704c7161f782590d7b644ab607b5f9c29cdfd63f))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.52.2 to ^0.53.0

## [0.3.3](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.3.2...instrumentation-openai-v0.3.3) (2025-09-29)


### Bug Fixes

* force new release-please PR ([#3123](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3123)) ([0dab838](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/0dab8383b5349e21a968fe2cedd8a6e2243f86d0))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.52.1 to ^0.52.2

## [0.3.2](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.3.1...instrumentation-openai-v0.3.2) (2025-09-25)


### Bug Fixes

* force new release-please PR ([#3098](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3098)) ([13c58e9](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/13c58e9ad77b266a03e34ffd4b61ab18c86f9d73))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.52.0 to ^0.52.1

## [0.3.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.3.0...instrumentation-openai-v0.3.1) (2025-09-24)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.51.0 to ^0.52.0

## [0.3.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.2.0...instrumentation-openai-v0.3.0) (2025-09-10)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3034](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3034)) ([bee0a66](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/bee0a66ef825145fb1a9b172c3468ccf0c97a820))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.50.0 to ^0.51.0

## [0.2.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.1.0...instrumentation-openai-v0.2.0) (2025-09-08)


### Features

* **deps:** update otel deps ([#3027](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3027)) ([fd9e262](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/fd9e262fabf4e8fd8e246b8967892fa26442968a))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.49.0 to ^0.50.0

## [0.1.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-openai-v0.0.1...instrumentation-openai-v0.1.0) (2025-09-01)


### Features

* **instrumentation-openai:** add instrumentation of openai SDK ([#2941](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2941)) ([3e575ba](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/3e575ba431963545938e3a6627d26a33b251c15f))

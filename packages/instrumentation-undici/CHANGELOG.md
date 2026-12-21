<!-- markdownlint-disable MD007 MD034 -->
# Changelog

## [0.37.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.36.1...instrumentation-undici-v0.37.0) (2026-12-16)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#4032](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/4032)) ([55b31a5](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/55b31a52510f749dc0c459814324f448084ee929))
* **instrumentation-undici:** support declarative configuration ([#3985](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3985)) ([d650041](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d6500419d128c5fe6bb97620e9b1986d5967e7f9))

## [0.36.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.36.0...instrumentation-undici-v0.36.1) (2026-12-03)


### Bug Fixes

* force new release PR ([#3958](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3958)) ([5162dd4](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5162dd49b61417f248effb352ac61b2c216ffee8))

## [0.36.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.35.1...instrumentation-undici-v0.36.0) (2026-12-02)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3954](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3954)) ([880fbd1](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/880fbd149b6a50425bb9751fa03647481563605c))


### Bug Fixes

* **instrumentation-undici:** correct url.query attribute ([#3815](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3815)) ([e52a99a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e52a99a4c099d68767f11346f84ecb9f39f76f44))

## [0.35.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.35.0...instrumentation-undici-v0.35.1) (2026-11-12)


### Bug Fixes

* **instrumentation-undici:** redact sensitive URL query parameters ([#3908](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3908)) ([5101a95](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5101a9578c02347faaff0acdb97aa696032122a0))

## [0.35.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.34.0...instrumentation-undici-v0.35.0) (2026-11-05)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3884](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3884)) ([a869573](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/a8695736b5c93aec499c75124b4a2a8e2f349dd0))


### Bug Fixes

* align peer-api range with package dependency peer-api ranges ([#3883](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3883)) ([7401ffa](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7401ffacd867de521577b681a8bdd2ac0d45b353))

## [0.34.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.33.0...instrumentation-undici-v0.34.0) (2026-10-20)


### ⚠ BREAKING CHANGES

* bump versions to SDK 3.0/API 1.10.0 ([#3839](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3839))
* raise minimum supported Node.js to 22.15.0, dropping 18 and 20 support ([#3847](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3847))

### Miscellaneous Chores

* bump versions to SDK 3.0/API 1.10.0 ([#3839](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3839)) ([cfdbfcc](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/cfdbfcc67f724eee24feedd8d930104cc587deb3))
* raise minimum supported Node.js to 22.15.0, dropping 18 and 20 support ([#3847](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3847)) ([79dc211](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/79dc2114b5a819d8b541c0744e5f49abde8f9b8c))

## [0.33.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.32.0...instrumentation-undici-v0.33.0) (2026-10-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3804](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3804)) ([36fcb9c](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/36fcb9cd8f83e0a1c1fdc0fbff795612215b10b7))
* **instrumentation-undici:** set network.protocol.version on client spans ([#3737](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3737)) ([5bd1049](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5bd1049ed3c3092b9bf9720b79660d427607b3f7))


### Bug Fixes

* **instrumentation-undici:** add `error.type` span attribute for requests that fail without a server response ([#3736](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3736)) ([97d88a9](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/97d88a94f679d967eafb6fa0480464d0215366ba))
* **instrumentation-undici:** add error.type to spans and metrics ([#3731](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3731)) ([914f249](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/914f249a07ba56b87d359b793340a3673acef32d))

## [0.32.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.31.0...instrumentation-undici-v0.32.0) (2026-08-31)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3716](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3716)) ([015582a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/015582a5b839b942c7a6a0aa8a60d1665b16663f))


### Bug Fixes

* **instrumentation-undici:** use low-cardinality error.type ([#3659](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3659)) ([3756dfa](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/3756dfa6b084f90ce81cf6be45d9deb8c72a9db6))

## [0.31.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.30.0...instrumentation-undici-v0.31.0) (2026-07-23)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3629](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3629)) ([466d5de](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/466d5def474cf251217881322ed4db13fad96b86))

## [0.30.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.29.0...instrumentation-undici-v0.30.0) (2026-07-03)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3593](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3593)) ([6dfb532](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/6dfb532ac16889c2f8656f2d9132a290e68cb570))

## [0.29.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.28.0...instrumentation-undici-v0.29.0) (2026-06-11)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3567](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3567)) ([bd569b5](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/bd569b54fbdbf4e7bb915c43ff7c6e88ab451738))

## [0.28.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.27.0...instrumentation-undici-v0.28.0) (2026-05-13)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3523](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3523)) ([e26a90a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e26a90af6e2fb4666b22388b770add7a60140c9b))

## [0.27.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.26.0...instrumentation-undici-v0.27.0) (2026-05-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3507](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3507)) ([e1ef3d1](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e1ef3d1b14f177afd738f1c967018c1dc6fc900e))


### Bug Fixes

* **instrumentation-undici:** do not record aborted requests as errors ([#3488](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3488)) ([cdaefde](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/cdaefde8f9bc436d9b591a721e2c554b6c24fcb5))

## [0.26.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.25.0...instrumentation-undici-v0.26.0) (2026-04-29)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3497](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3497)) ([a91133a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/a91133aa0aac9486eda26f3338d7673851b8bd69))

## [0.25.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.24.0...instrumentation-undici-v0.25.0) (2026-04-17)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3479](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3479)) ([8891261](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/8891261cb590efcb661bd9f8afec4d1adf885ad8))

## [0.24.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.23.0...instrumentation-undici-v0.24.0) (2026-03-25)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3450](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3450)) ([c8df394](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/c8df394f02d68ae48a79a50258682c09dac13b8b))

## [0.23.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.22.0...instrumentation-undici-v0.23.0) (2026-03-04)


### Features

* **deps:** update deps matching "@opentelemetry/*" ([#3411](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3411)) ([7f4b776](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7f4b776abbe22aa38d2e9f36c22aa293a9e31687))

## [0.22.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.21.0...instrumentation-undici-v0.22.0) (2026-02-16)


### ⚠ BREAKING CHANGES

* **instrumentation-undici:** fix header capture to match spec ([#3378](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3378))

### Features

* **deps:** update deps matching "@opentelemetry/*" ([#3383](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3383)) ([d3ac785](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d3ac7851d69d0781c2c631012937a73998b744e1))
* **instrumentation-undici:** support "QUERY" as a known HTTP method ([#3374](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3374)) ([4754713](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/47547133da08518bb0bcdcc79017d610d90f1d6f))


### Bug Fixes

* **instrumentation-undici:** fix header capture to match spec ([#3378](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3378)) ([f55d048](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/f55d04836afeb4c6b0651194d50f56eef92a79a9))

## [0.21.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.20.0...instrumentation-undici-v0.21.0) (2026-01-21)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3353](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3353)) ([a56bbdc](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/a56bbdc34a5015b0a5fdcb7522f168cfc90ba95c))

## [0.20.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.19.0...instrumentation-undici-v0.20.0) (2026-01-14)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3332](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3332)) ([925a150](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/925a1501ce0d082c6845d36e7c964e625ee3de0c))
* **deps:** update deps matching '@opentelemetry/*' ([#3340](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3340)) ([2954943](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/29549434e7204b03d58635eb20352efee0e797d4))

## [0.19.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.18.0...instrumentation-undici-v0.19.0) (2025-11-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3210](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3210)) ([2d675d3](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/2d675d368a1b8df0599bc5f6462db535a225c0b6))

## [0.18.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.17.0...instrumentation-undici-v0.18.0) (2025-10-21)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3187](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3187)) ([ab96334](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/ab9633455794de79964e60775c804791d19259bc))

## [0.17.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.16.2...instrumentation-undici-v0.17.0) (2025-10-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3145](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3145)) ([704c716](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/704c7161f782590d7b644ab607b5f9c29cdfd63f))

## [0.16.2](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.16.1...instrumentation-undici-v0.16.2) (2025-09-29)


### Bug Fixes

* force new release-please PR ([#3123](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3123)) ([0dab838](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/0dab8383b5349e21a968fe2cedd8a6e2243f86d0))

## [0.16.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.16.0...instrumentation-undici-v0.16.1) (2025-09-25)


### Bug Fixes

* force new release-please PR ([#3098](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3098)) ([13c58e9](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/13c58e9ad77b266a03e34ffd4b61ab18c86f9d73))

## [0.16.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.15.0...instrumentation-undici-v0.16.0) (2025-09-10)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3034](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3034)) ([bee0a66](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/bee0a66ef825145fb1a9b172c3468ccf0c97a820))

## [0.15.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.14.0...instrumentation-undici-v0.15.0) (2025-09-08)


### Features

* **deps:** update otel deps ([#3027](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3027)) ([fd9e262](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/fd9e262fabf4e8fd8e246b8967892fa26442968a))

## [0.14.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.13.2...instrumentation-undici-v0.14.0) (2025-07-09)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2930](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2930)) ([e4ab2a9](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e4ab2a932084016f9750bd09d3f9a469c44628ea))

## [0.13.2](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.13.1...instrumentation-undici-v0.13.2) (2025-07-04)


### Bug Fixes

* **deps:** update all patch versions ([#2832](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2832)) ([e45605d](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e45605d0e70158b0ea868bc3c8acb65095d6d4d1))

## [0.13.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.13.0...instrumentation-undici-v0.13.1) (2025-06-05)


### Bug Fixes

* **instr-undici:** fix user agent extraction and handle of multiple values on headers ([#2875](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2875)) ([8820f65](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/8820f6569ac95d351b63d9e08375824775e9e561))

## [0.13.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.12.0...instrumentation-undici-v0.13.0) (2025-06-02)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2871](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2871)) ([d33c6f2](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d33c6f232a3c5673e618fa62692d2d3bbfe4c0fc))

## [0.12.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.11.0...instrumentation-undici-v0.12.0) (2025-05-15)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2828](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2828)) ([59c2a4c](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/59c2a4c002992518da2d91b4ceb24f8479ad2346))

## [0.11.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.10.1...instrumentation-undici-v0.11.0) (2025-03-18)


### ⚠ BREAKING CHANGES

* chore!: Update to 2.x and 0.200.x @opentelemetry/* packages from opentelemetry-js.git per [2.x upgrade guide](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/upgrade-to-2.x.md)
  * The minimum supported Node.js has been raised to ^18.19.0 || >=20.6.0. This means that support for Node.js 14 and 16 has been dropped.
  * The minimum supported TypeScript version has been raised to 5.0.4.
  * The compilation target for transpiled TypeScript has been raised to ES2022 (from ES2017).

### Bug Fixes

* **deps:** update otel core experimental to ^0.57.2 ([#2716](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2716)) ([d2a9a20](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d2a9a20f1cd8c46c842e18490a4eba36fd71c2da))


### Miscellaneous Chores

* update to JS SDK 2.x ([#2738](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2738)) ([7fb4ba3](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7fb4ba3bc36dc616bd86375cfd225722b850d0d5))

## [0.10.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.10.0...instrumentation-undici-v0.10.1) (2025-02-19)


### Bug Fixes

* **deps:** update otel core experimental to ^0.57.1 ([#2687](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2687)) ([5e20fe2](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5e20fe2f450a1be4ea100e8a6d196e33ccff0cda))

## [0.10.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.9.0...instrumentation-undici-v0.10.0) (2024-12-18)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2608](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2608)) ([aa46705](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/aa46705d2fd1bd5ee6d763ac8cd73a7630889d34))

## [0.9.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.8.0...instrumentation-undici-v0.9.0) (2024-12-04)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2582](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2582)) ([5df02cb](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5df02cbb35681d2b5cce359dda7b023d7bf339f2))

## [0.8.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.7.1...instrumentation-undici-v0.8.0) (2024-11-18)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2535](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2535)) ([5223a6c](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5223a6ca10c5930cf2753271e1e670ae682d6d9c))

## [0.7.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.7.0...instrumentation-undici-v0.7.1) (2024-11-07)


### Bug Fixes

* **instrumentation-undici:** fix a possible crash if the request path is a full URL ([#2518](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2518)) ([28e209a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/28e209a9da36bc4e1f8c2b0db7360170ed46cb80)), closes [#2471](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2471)
* **instrumentation-undici:** Fix RequestType ([#2503](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2503)) ([9a20e15](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/9a20e15547669450987b2bb7cab193f17e04ebb7))

## [0.7.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.6.0...instrumentation-undici-v0.7.0) (2024-10-25)


### Features

* update "@opentelemetry/*" dependencies to 1.27.0/0.54.0 ([2822511](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/2822511a8acffb875ebd67ff2cf95980a9ddc01e))

## [0.6.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.5.0...instrumentation-undici-v0.6.0) (2024-09-02)


### Features

* update deps matching "@opentelemetry/" ([9fa058e](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/9fa058ebb919de4e2a4e1af95b3c792c6ea962ac))

## [0.5.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.4.0...instrumentation-undici-v0.5.0) (2024-08-27)


### Features

* **instrumentation-undici:** Add `responseHook` ([#2356](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2356)) ([60a99c9](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/60a99c98fd3a5594c7c2234184f06166b375e707))


### Bug Fixes

* **instr-undici:** fix issue with config in constructor ([#2395](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2395)) ([ca70bb9](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/ca70bb9c8cc8128bd202a8a9a29bb5c788ea5332))

## [0.4.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.3.0...instrumentation-undici-v0.4.0) (2024-07-03)


### ⚠ BREAKING CHANGES

* export instrumentations only as named export ([#2296](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2296))
* standardize supported versions and set upper bound limit ([#2196](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2196))

### Bug Fixes

* export instrumentations only as named export ([#2296](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2296)) ([0ed4038](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/0ed40384287a8d06549c2a9c98a26ea9b068c472))
* **instr-undici:** respect requireParent flag when INVALID_SPAN_CONTEXT is used ([#2273](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2273)) ([b08f01f](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/b08f01f2d4604c14334b860e411eb55c58631171))
* **instr-undici:** wrong user agent reported if no user agent were set ([#2282](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2282)) ([72e3f66](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/72e3f66c2049189172491a166a20c1af3f547ee5))
* standardize supported versions and set upper bound limit ([#2196](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2196)) ([01c28ae](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/01c28ae016ed32f9968e52bc91e3e3700dcef82e))

## [0.3.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.2.0...instrumentation-undici-v0.3.0) (2024-06-06)


### Features

* update otel core dependencies ([#2257](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2257)) ([71c15d5](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/71c15d597276773c19c16c1117b8d151892e5366))

## [0.2.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/instrumentation-undici-v0.1.0...instrumentation-undici-v0.2.0) (2024-04-25)


### Features

* **deps:** update otel-js to 0.51.0 ([80cbee7](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/80cbee73130c65c8ccd78384485a7be8d2a4a84b))
* **instr-undici:** add instrumentation for `undici` versions `&gt;=5 &lt;7` and global `fetch` API ([#1951](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/1951)) ([fe18e2f](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/fe18e2fbb2a6535cb72f314fdb1550a3a4160403))
* remove generic type from instrumentations ([80cbee7](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/80cbee73130c65c8ccd78384485a7be8d2a4a84b))

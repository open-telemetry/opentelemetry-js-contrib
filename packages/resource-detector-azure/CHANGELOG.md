<!-- markdownlint-disable MD007 MD034 -->
# Changelog

## [0.35.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.34.1...resource-detector-azure-v0.35.0) (2026-12-16)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#4032](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/4032)) ([55b31a5](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/55b31a52510f749dc0c459814324f448084ee929))
* **resource-detector-azure:** add App Service identity attributes ([#3705](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3705)) ([0d12082](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/0d12082475d0bd284996f8c6f7cc943af40bb4eb))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.73.1 to ^0.74.0

## [0.34.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.34.0...resource-detector-azure-v0.34.1) (2026-12-03)


### Bug Fixes

* force new release PR ([#3958](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3958)) ([5162dd4](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5162dd49b61417f248effb352ac61b2c216ffee8))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.73.0 to ^0.73.1

## [0.34.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.33.0...resource-detector-azure-v0.34.0) (2026-12-02)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3954](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3954)) ([880fbd1](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/880fbd149b6a50425bb9751fa03647481563605c))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.72.0 to ^0.73.0

## [0.33.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.32.0...resource-detector-azure-v0.33.0) (2026-11-05)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3884](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3884)) ([a869573](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/a8695736b5c93aec499c75124b4a2a8e2f349dd0))
* **resource-detector-azure:** detect AKS pod identity ([#3860](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3860)) ([d49c2fd](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d49c2fd5ac5a0758f9b1569e3f2ba7e8232ee912))


### Bug Fixes

* align peer-api range with package dependency peer-api ranges ([#3883](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3883)) ([7401ffa](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7401ffacd867de521577b681a8bdd2ac0d45b353))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.71.0 to ^0.72.0

## [0.32.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.31.0...resource-detector-azure-v0.32.0) (2026-10-20)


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

## [0.31.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.30.0...resource-detector-azure-v0.31.0) (2026-10-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3804](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3804)) ([36fcb9c](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/36fcb9cd8f83e0a1c1fdc0fbff795612215b10b7))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.69.0 to ^0.70.0

## [0.30.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.29.0...resource-detector-azure-v0.30.0) (2026-08-31)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3716](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3716)) ([015582a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/015582a5b839b942c7a6a0aa8a60d1665b16663f))


### Bug Fixes

* **resource-detector-azure:** read AKS cluster metadata from a mounted ConfigMap ([#3649](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3649)) ([ab50f97](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/ab50f97aec410f888640ffc41c70dbf110a44597))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.68.0 to ^0.69.0

## [0.29.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.28.0...resource-detector-azure-v0.29.0) (2026-07-23)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3629](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3629)) ([466d5de](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/466d5def474cf251217881322ed4db13fad96b86))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.67.0 to ^0.68.0

## [0.28.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.27.0...resource-detector-azure-v0.28.0) (2026-07-03)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3593](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3593)) ([6dfb532](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/6dfb532ac16889c2f8656f2d9132a290e68cb570))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.66.0 to ^0.67.0

## [0.27.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.26.0...resource-detector-azure-v0.27.0) (2026-06-11)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3567](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3567)) ([bd569b5](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/bd569b54fbdbf4e7bb915c43ff7c6e88ab451738))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.65.0 to ^0.66.0

## [0.26.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.25.0...resource-detector-azure-v0.26.0) (2026-05-13)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3523](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3523)) ([e26a90a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e26a90af6e2fb4666b22388b770add7a60140c9b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.64.0 to ^0.65.0

## [0.25.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.24.0...resource-detector-azure-v0.25.0) (2026-05-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3507](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3507)) ([e1ef3d1](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e1ef3d1b14f177afd738f1c967018c1dc6fc900e))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.63.0 to ^0.64.0

## [0.24.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.23.0...resource-detector-azure-v0.24.0) (2026-04-29)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3497](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3497)) ([a91133a](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/a91133aa0aac9486eda26f3338d7673851b8bd69))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.62.0 to ^0.63.0

## [0.23.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.22.0...resource-detector-azure-v0.23.0) (2026-04-17)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3479](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3479)) ([8891261](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/8891261cb590efcb661bd9f8afec4d1adf885ad8))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.61.0 to ^0.62.0

## [0.22.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.21.0...resource-detector-azure-v0.22.0) (2026-03-25)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3450](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3450)) ([c8df394](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/c8df394f02d68ae48a79a50258682c09dac13b8b))
* **resource-detector-azure:** add detector for Azure Container Apps ([#3289](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3289)) ([8014376](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/80143762c334ea0c90263ac330fa29c70323cd9d))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.60.0 to ^0.61.0

## [0.21.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.20.0...resource-detector-azure-v0.21.0) (2026-03-04)


### Features

* **deps:** update deps matching "@opentelemetry/*" ([#3411](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3411)) ([7f4b776](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7f4b776abbe22aa38d2e9f36c22aa293a9e31687))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.59.0 to ^0.60.0

## [0.20.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.19.0...resource-detector-azure-v0.20.0) (2026-02-16)


### Features

* **deps:** update deps matching "@opentelemetry/*" ([#3383](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3383)) ([d3ac785](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d3ac7851d69d0781c2c631012937a73998b744e1))
* **resource-detector-azure:** Add AKS Resource Detector ([#3371](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3371)) ([44990b4](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/44990b49e87e9e54ff845d5dfd7bfc4275886931))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.58.0 to ^0.59.0

## [0.19.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.18.0...resource-detector-azure-v0.19.0) (2026-01-21)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3353](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3353)) ([a56bbdc](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/a56bbdc34a5015b0a5fdcb7522f168cfc90ba95c))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.57.0 to ^0.58.0

## [0.18.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.17.0...resource-detector-azure-v0.18.0) (2026-01-14)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3332](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3332)) ([925a150](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/925a1501ce0d082c6845d36e7c964e625ee3de0c))
* **deps:** update deps matching '@opentelemetry/*' ([#3340](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3340)) ([2954943](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/29549434e7204b03d58635eb20352efee0e797d4))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.56.0 to ^0.57.0

## [0.17.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.16.0...resource-detector-azure-v0.17.0) (2025-12-17)


### Features

* apply rule @typescript-eslint/explicit-member-accessibility ([#3250](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3250)) ([d0f9491](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d0f94913cfd7fccc29053a0dc6f6aef6572235cc))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.55.0 to ^0.56.0

## [0.16.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.15.0...resource-detector-azure-v0.16.0) (2025-11-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3210](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3210)) ([2d675d3](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/2d675d368a1b8df0599bc5f6462db535a225c0b6))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.54.0 to ^0.55.0

## [0.15.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.14.0...resource-detector-azure-v0.15.0) (2025-10-21)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3187](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3187)) ([ab96334](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/ab9633455794de79964e60775c804791d19259bc))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.53.0 to ^0.54.0

## [0.14.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.13.2...resource-detector-azure-v0.14.0) (2025-10-06)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3145](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3145)) ([704c716](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/704c7161f782590d7b644ab607b5f9c29cdfd63f))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.52.2 to ^0.53.0

## [0.13.2](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.13.1...resource-detector-azure-v0.13.2) (2025-09-29)


### Bug Fixes

* force new release-please PR ([#3123](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3123)) ([0dab838](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/0dab8383b5349e21a968fe2cedd8a6e2243f86d0))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.52.1 to ^0.52.2

## [0.13.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.13.0...resource-detector-azure-v0.13.1) (2025-09-25)


### Bug Fixes

* force new release-please PR ([#3098](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3098)) ([13c58e9](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/13c58e9ad77b266a03e34ffd4b61ab18c86f9d73))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.52.0 to ^0.52.1

## [0.13.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.12.0...resource-detector-azure-v0.13.0) (2025-09-24)


### ⚠ BREAKING CHANGES

* **resource-detector-azure:** This updates the Semantic Conventions of the emitted resource attributes from v1.19.0 to v1.37.0 which involves these breaking changes:
    * App Service resource detector: `deployment.environment` -> `deployment.environment.name`
      This changed in semconv v1.27.0 as part of https://github.com/open-telemetry/semantic-conventions/pull/1075
    * Semconv v1.35.0 naming convention changes (https://github.com/open-telemetry/semantic-conventions/blob/main/CHANGELOG.md#v1350) resulted in a change in the name of some `cloud.platform` values:
        * `azure_app_service` -> `azure.app_service`
        * `azure_vm` -> `azure.vm`
        * `azure_functions` -> `azure.functions`

### Features

* **resource-detector-azure:** update semconv usage to ATTR_ exports, update to semconv v1.37.0 ([#3063](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3063)) ([8e1ca48](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/8e1ca48343b07f8fde3527bba727d721208491b1))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.51.0 to ^0.52.0

## [0.12.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.11.0...resource-detector-azure-v0.12.0) (2025-09-10)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#3034](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3034)) ([bee0a66](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/bee0a66ef825145fb1a9b172c3468ccf0c97a820))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.50.0 to ^0.51.0

## [0.11.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.10.0...resource-detector-azure-v0.11.0) (2025-09-08)


### Features

* **deps:** update otel deps ([#3027](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3027)) ([fd9e262](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/fd9e262fabf4e8fd8e246b8967892fa26442968a))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.49.0 to ^0.50.0

## [0.10.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.9.0...resource-detector-azure-v0.10.0) (2025-07-09)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2930](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2930)) ([e4ab2a9](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e4ab2a932084016f9750bd09d3f9a469c44628ea))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.48.0 to ^0.49.0

## [0.9.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.8.0...resource-detector-azure-v0.9.0) (2025-06-02)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2871](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2871)) ([d33c6f2](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d33c6f232a3c5673e618fa62692d2d3bbfe4c0fc))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.47.0 to ^0.48.0

## [0.8.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.7.0...resource-detector-azure-v0.8.0) (2025-05-15)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2828](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2828)) ([59c2a4c](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/59c2a4c002992518da2d91b4ceb24f8479ad2346))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.46.0 to ^0.47.0

## [0.7.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.6.1...resource-detector-azure-v0.7.0) (2025-03-18)


### ⚠ BREAKING CHANGES

* chore!: Update to 2.x and 0.200.x @opentelemetry/* packages from opentelemetry-js.git per [2.x upgrade guide](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/upgrade-to-2.x.md)
  * The minimum supported Node.js has been raised to ^18.19.0 || >=20.6.0. This means that support for Node.js 14 and 16 has been dropped.
  * The minimum supported TypeScript version has been raised to 5.0.4.
  * The compilation target for transpiled TypeScript has been raised to ES2022 (from ES2017).

### Bug Fixes

* **deps:** update otel core experimental to ^0.57.2 ([#2716](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2716)) ([d2a9a20](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/d2a9a20f1cd8c46c842e18490a4eba36fd71c2da))


### Miscellaneous Chores

* update to JS SDK 2.x ([#2738](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2738)) ([7fb4ba3](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7fb4ba3bc36dc616bd86375cfd225722b850d0d5))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.45.1 to ^0.46.0

## [0.6.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.6.0...resource-detector-azure-v0.6.1) (2025-02-19)


### Bug Fixes

* **deps:** update otel core experimental to ^0.57.1 ([#2687](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2687)) ([5e20fe2](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5e20fe2f450a1be4ea100e8a6d196e33ccff0cda))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.45.0 to ^0.45.1

## [0.6.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.5.0...resource-detector-azure-v0.6.0) (2025-01-20)


### Features

* **detectors:** generate esm build files too ([#2636](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2636)) ([c2ad0af](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/c2ad0af34e1570f3609beefc4a8d41ddfb7f8f77))
* **detectors:** mark as side effect free ([#2663](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2663)) ([e9263a3](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/e9263a36255c0016cca78bf16c4598f23519d5f1))

## [0.5.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.4.0...resource-detector-azure-v0.5.0) (2024-12-18)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2608](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2608)) ([aa46705](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/aa46705d2fd1bd5ee6d763ac8cd73a7630889d34))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.44.0 to ^0.45.0

## [0.4.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.3.0...resource-detector-azure-v0.4.0) (2024-12-04)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2582](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2582)) ([5df02cb](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5df02cbb35681d2b5cce359dda7b023d7bf339f2))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.43.0 to ^0.44.0

## [0.3.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.12...resource-detector-azure-v0.3.0) (2024-11-18)


### Features

* **deps:** update deps matching '@opentelemetry/*' ([#2535](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2535)) ([5223a6c](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/5223a6ca10c5930cf2753271e1e670ae682d6d9c))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.42.0 to ^0.43.0

## [0.2.12](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.11...resource-detector-azure-v0.2.12) (2024-10-25)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.41.0 to ^0.42.0

## [0.2.11](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.10...resource-detector-azure-v0.2.11) (2024-09-02)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.40.0 to ^0.41.0

## [0.2.10](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.9...resource-detector-azure-v0.2.10) (2024-08-27)


### Bug Fixes

* **detector-azure:** suppress tracing for AzureVmDetector ([#2371](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2371)) ([5952127](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/595212739068c16c7ab9e407340983a0784efde6))

## [0.2.9](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.8...resource-detector-azure-v0.2.9) (2024-06-10)


### Bug Fixes

* **azure-functions-resource-detector:** Update Azure Functions Detector to Consider WEBSITE_SKU ([#2251](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2251)) ([93776fa](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/93776fad10fb46ba4ba2bfe31a4825ec0929fd50))

## [0.2.8](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.7...resource-detector-azure-v0.2.8) (2024-06-06)


### Bug Fixes

* Update Azure Functions Detector Collected Attributes ([#2233](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2233)) ([7272ca8](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7272ca85625248718c6276559b36853ea93ae97e))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.39.0 to ^0.40.0

## [0.2.7](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.6...resource-detector-azure-v0.2.7) (2024-04-25)


### Bug Fixes

* revert modifications to Apache license ([#2105](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/2105)) ([4590c8d](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/4590c8df184bbcb9bd67ce1111df9f25f865ccf2))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.38.0 to ^0.39.0

## [0.2.6](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.5...resource-detector-azure-v0.2.6) (2024-04-03)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.37.0 to ^0.38.0

## [0.2.3](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.2...resource-detector-azure-v0.2.3) (2024-01-04)


### Bug Fixes

* Fix Azure Fns Detector When Running with App Service Detector ([#1884](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/1884)) ([006c963](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/006c963721b2040416e312d7e469fdd9755410d7))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.35.0 to ^0.35.1

## [0.2.2](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.1...resource-detector-azure-v0.2.2) (2023-12-07)


### Bug Fixes

* **resource-detector-azure:** only detect Azure Functions when FUNCTIONS_EXTENSION_VERSION is defined ([#1846](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/1846)) ([8f2a195](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/8f2a195d405c173ed7b817db63a1735af424a3e8))

## [0.2.1](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.2.0...resource-detector-azure-v0.2.1) (2023-11-22)


### Bug Fixes

* Export All Azure Resource Detectors ([#1800](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/1800)) ([7370386](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/7370386f2ea0d156434a127aac4e90af67b9457b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.34.3 to ^0.35.0

## [0.2.0](https://github.com/open-telemetry/opentelemetry-js-contrib/compare/resource-detector-azure-v0.1.0...resource-detector-azure-v0.2.0) (2023-11-13)


### Features

* Add Azure App Service, Azure Functions, and VM Resource Detectors ([#1740](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/1740)) ([1b0caa6](https://github.com/open-telemetry/opentelemetry-js-contrib/commit/1b0caa61972d969e3baea6a7db365e66dafe0c5d))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/contrib-test-utils bumped from ^0.34.1 to ^0.34.3

## 0.1.0

### Features

* Added resource detectors for Azure App Services and VMs ([#1740](https://github.com/open-telemetry/opentelemetry-js-contrib/pull/1740))

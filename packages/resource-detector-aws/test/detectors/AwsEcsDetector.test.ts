/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as nock from 'nock';
import * as sinon from 'sinon';
import {
  assertEmptyResource,
  assertContainerResource,
} from '@opentelemetry/contrib-test-utils';
import { Resource, detectResources } from '@opentelemetry/resources';
import {
  ATTR_AWS_ECS_CLUSTER_ARN,
  ATTR_AWS_ECS_CONTAINER_ARN,
  ATTR_AWS_ECS_LAUNCHTYPE,
  ATTR_AWS_ECS_TASK_ARN,
  ATTR_AWS_ECS_TASK_FAMILY,
  ATTR_AWS_ECS_TASK_REVISION,
  ATTR_AWS_LOG_GROUP_ARNS,
  ATTR_AWS_LOG_GROUP_NAMES,
  ATTR_AWS_LOG_STREAM_ARNS,
  ATTR_AWS_LOG_STREAM_NAMES,
  ATTR_CLOUD_ACCOUNT_ID,
  ATTR_CLOUD_AVAILABILITY_ZONE,
  ATTR_CLOUD_PLATFORM,
  ATTR_CLOUD_PROVIDER,
  ATTR_CLOUD_REGION,
  ATTR_CLOUD_RESOURCE_ID,
  ATTR_CONTAINER_ID,
  CLOUD_PROVIDER_VALUE_AWS,
  CLOUD_PLATFORM_VALUE_AWS_ECS,
} from '../../src/semconv';
import { readFileSync } from 'fs';
import * as os from 'os';
import { join } from 'path';

import { awsEcsDetector } from '../../src';
import { AwsEcsDetector } from '../../src/detectors/AwsEcsDetector';

interface EcsResourceAttributes {
  readonly accountId?: string;
  readonly region?: string;
  readonly zone?: string;
  readonly clusterArn?: string;
  readonly containerArn?: string;
  readonly launchType?: 'ec2' | 'fargate';
  readonly taskArn?: string;
  readonly taskFamily?: string;
  readonly taskRevision?: string;
  readonly dockerId?: string;
  readonly logGroupNames?: Array<string>;
  readonly logGroupArns?: Array<string>;
  readonly logStreamNames?: Array<string>;
  readonly logStreamArns?: Array<string>;
}

const assertEcsResource = (
  resource: Resource,
  validations: EcsResourceAttributes
) => {
  assert.strictEqual(
    resource.attributes[ATTR_CLOUD_PROVIDER],
    CLOUD_PROVIDER_VALUE_AWS
  );
  assert.strictEqual(
    resource.attributes[ATTR_CLOUD_PLATFORM],
    CLOUD_PLATFORM_VALUE_AWS_ECS
  );
  if (validations.accountId) {
    assert.strictEqual(
      resource.attributes[ATTR_CLOUD_ACCOUNT_ID],
      validations.accountId
    );
  }
  if (validations.region) {
    assert.strictEqual(
      resource.attributes[ATTR_CLOUD_REGION],
      validations.region
    );
  }
  if (validations.zone) {
    assert.strictEqual(
      resource.attributes[ATTR_CLOUD_AVAILABILITY_ZONE],
      validations.zone
    );
  }
  if (validations.containerArn) {
    assert.strictEqual(
      resource.attributes[ATTR_AWS_ECS_CONTAINER_ARN],
      validations.containerArn
    );
    assert.strictEqual(
      resource.attributes[ATTR_CLOUD_RESOURCE_ID],
      validations.containerArn
    );
  }
  if (validations.clusterArn) {
    assert.strictEqual(
      resource.attributes[ATTR_AWS_ECS_CLUSTER_ARN],
      validations.clusterArn
    );
  }
  if (validations.launchType) {
    assert.strictEqual(
      resource.attributes[ATTR_AWS_ECS_LAUNCHTYPE],
      validations.launchType
    );
  }
  if (validations.taskArn) {
    assert.strictEqual(
      resource.attributes[ATTR_AWS_ECS_TASK_ARN],
      validations.taskArn
    );
  }
  if (validations.taskFamily) {
    assert.strictEqual(
      resource.attributes[ATTR_AWS_ECS_TASK_FAMILY],
      validations.taskFamily
    );
  }
  if (validations.taskRevision) {
    assert.strictEqual(
      resource.attributes[ATTR_AWS_ECS_TASK_REVISION],
      validations.taskRevision
    );
  }
  if (validations.logGroupNames) {
    assert.deepEqual(
      resource.attributes[ATTR_AWS_LOG_GROUP_NAMES],
      validations.logGroupNames
    );
  }
  if (validations.logGroupArns) {
    assert.deepEqual(
      resource.attributes[ATTR_AWS_LOG_GROUP_ARNS],
      validations.logGroupArns
    );
  }
  if (validations.logStreamNames) {
    assert.deepEqual(
      resource.attributes[ATTR_AWS_LOG_STREAM_NAMES],
      validations.logStreamNames
    );
  }
  if (validations.logStreamArns) {
    assert.deepEqual(
      resource.attributes[ATTR_AWS_LOG_STREAM_ARNS],
      validations.logStreamArns
    );
  }
};

describe('AwsEcsResourceDetector', () => {
  const errorMsg = {
    fileNotFoundError: new Error('cannot find cgroup file'),
  };

  const correctCgroupData =
    'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklm';
  const unexpectedCgroupdata =
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const noisyCgroupData = `\n\n\n abcdefghijklmnopqrstuvwxyz \n ${correctCgroupData}`;
  const multiValidCgroupData = `${unexpectedCgroupdata}\n${correctCgroupData}\nbcd${unexpectedCgroupdata}`;
  const hostNameData = 'abcd.test.testing.com';

  let readStub;

  beforeEach(() => {
    process.env.ECS_CONTAINER_METADATA_URI_V4 = '';
    process.env.ECS_CONTAINER_METADATA_URI = '';
  });

  afterEach(() => {
    sinon.restore();
  });

  it('should successfully return resource data with noisy cgroup file', async () => {
    process.env.ECS_CONTAINER_METADATA_URI = 'ecs_metadata_v3_uri';
    sinon.stub(os, 'hostname').returns(hostNameData);
    readStub = sinon
      .stub(AwsEcsDetector, 'readFileAsync' as any)
      .resolves(noisyCgroupData);

    const resource = detectResources({ detectors: [awsEcsDetector] });
    await resource.waitForAsyncAttributes?.();

    sinon.assert.calledOnce(readStub);
    assert.ok(resource);
    assertEcsResource(resource, {});
    assertContainerResource(resource, {
      name: 'abcd.test.testing.com',
      id: 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklm',
    });
  });

  it('should always return first valid line of data', async () => {
    process.env.ECS_CONTAINER_METADATA_URI = 'ecs_metadata_v3_uri';
    sinon.stub(os, 'hostname').returns(hostNameData);
    readStub = sinon
      .stub(AwsEcsDetector, 'readFileAsync' as any)
      .resolves(multiValidCgroupData);

    const resource = detectResources({ detectors: [awsEcsDetector] });
    await resource.waitForAsyncAttributes?.();

    sinon.assert.calledOnce(readStub);
    assert.ok(resource);
    assertEcsResource(resource, {});
    assertContainerResource(resource, {
      name: 'abcd.test.testing.com',
      id: 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklm',
    });
  });

  it('should empty resource without accessing files', async () => {
    sinon.stub(os, 'hostname').returns(hostNameData);
    readStub = sinon
      .stub(AwsEcsDetector, 'readFileAsync' as any)
      .resolves(correctCgroupData);

    const resource = detectResources({ detectors: [awsEcsDetector] });
    await resource.waitForAsyncAttributes?.();

    sinon.assert.notCalled(readStub);
    assert.ok(resource);
    assertEmptyResource(resource);
  });

  describe('with Metadata URI v4 available', () => {
    const ECS_CONTAINER_METADATA_URI_V4 =
      'http://169.254.170.2/v4/96d36db6cf2942269b2c2c0c9540c444-4190541037';

    beforeEach(() => {
      process.env.ECS_CONTAINER_METADATA_URI_V4 = ECS_CONTAINER_METADATA_URI_V4;
    });

    describe('when successfully retrieving the data', () => {
      function generateLaunchTypeTests(
        resourceAttributes: EcsResourceAttributes,
        suffix = ''
      ) {
        let nockScope: nock.Scope;

        beforeEach(() => {
          function readTestFileName(testFileName: string) {
            const testResource = join(
              __dirname,
              `test-resources/${testFileName}`
            );

            return readFileSync(testResource, 'utf-8');
          }

          const containerResponseBody = readTestFileName(
            `metadatav4-response-container-${resourceAttributes.launchType!}${suffix}.json`
          );
          const taskResponseBody = readTestFileName(
            `metadatav4-response-task-${resourceAttributes.launchType!}${suffix}.json`
          );

          nockScope = nock('http://169.254.170.2:80')
            .persist(false)
            .get('/v4/96d36db6cf2942269b2c2c0c9540c444-4190541037')
            .reply(200, () => containerResponseBody)
            .get('/v4/96d36db6cf2942269b2c2c0c9540c444-4190541037/task')
            .reply(200, () => taskResponseBody);
        });

        afterEach(() => {
          if (nockScope) {
            nockScope.done();
          }
        });

        it('should successfully return resource data', async () => {
          sinon.stub(os, 'hostname').returns(hostNameData);
          readStub = sinon
            .stub(AwsEcsDetector, 'readFileAsync' as any)
            .resolves(correctCgroupData);

          const resource = detectResources({ detectors: [awsEcsDetector] });
          await resource.waitForAsyncAttributes?.();

          sinon.assert.calledOnce(readStub);
          assert.ok(resource);
          assertEcsResource(resource, resourceAttributes);
          assertContainerResource(resource, {
            name: 'abcd.test.testing.com',
            id: 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklm',
          });
        });

        it('should use the metadata DockerId as container ID without cgroup file', async () => {
          sinon.stub(os, 'hostname').returns(hostNameData);
          readStub = sinon
            .stub(AwsEcsDetector, 'readFileAsync' as any)
            .rejects(errorMsg.fileNotFoundError);

          const resource = detectResources({ detectors: [awsEcsDetector] });
          await resource.waitForAsyncAttributes?.();

          sinon.assert.calledOnce(readStub);
          assert.ok(resource);
          assertEcsResource(resource, resourceAttributes);
          assertContainerResource(resource, {
            name: 'abcd.test.testing.com',
            id: resourceAttributes.dockerId,
          });
        });

        it('should use the metadata DockerId as container ID when cgroup file does not contain valid container ID', async () => {
          sinon.stub(os, 'hostname').returns(hostNameData);
          readStub = sinon
            .stub(AwsEcsDetector, 'readFileAsync' as any)
            .resolves('');

          const resource = detectResources({ detectors: [awsEcsDetector] });
          await resource.waitForAsyncAttributes?.();

          sinon.assert.calledOnce(readStub);
          assert.ok(resource);
          assertEcsResource(resource, resourceAttributes);
          assertContainerResource(resource, {
            name: 'abcd.test.testing.com',
            id: resourceAttributes.dockerId,
          });
        });

        it('should return resource only with container ID attribute without hostname', async () => {
          sinon.stub(os, 'hostname').returns('');
          readStub = sinon
            .stub(AwsEcsDetector, 'readFileAsync' as any)
            .resolves(correctCgroupData);

          const resource = detectResources({ detectors: [awsEcsDetector] });
          await resource.waitForAsyncAttributes?.();

          sinon.assert.calledOnce(readStub);
          assert.ok(resource);
          assertEcsResource(resource, resourceAttributes);
          assertContainerResource(resource, {
            id: 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklm',
          });
        });

        it('should return metadata v4 resource attributes when hostname and cgroup container ID are invalid', async () => {
          sinon.stub(os, 'hostname').returns('');
          readStub = sinon
            .stub(AwsEcsDetector, 'readFileAsync' as any)
            .rejects(errorMsg.fileNotFoundError);

          const resource = detectResources({ detectors: [awsEcsDetector] });
          await resource.waitForAsyncAttributes?.();

          sinon.assert.calledOnce(readStub);
          assert.ok(resource);
          assertEcsResource(resource, resourceAttributes);
          assertContainerResource(resource, {
            id: resourceAttributes.dockerId,
          });
        });
      }

      describe('on Ec2', () => {
        describe('with AWS CloudWatch as log driver', () => {
          generateLaunchTypeTests({
            clusterArn: 'arn:aws:ecs:us-west-2:111122223333:cluster/default',
            containerArn:
              'arn:aws:ecs:us-west-2:111122223333:container/0206b271-b33f-47ab-86c6-a0ba208a70a9',
            launchType: 'ec2',
            taskArn:
              'arn:aws:ecs:us-west-2:111122223333:task/default/158d1c8083dd49d6b527399fd6414f5c',
            taskFamily: 'curltest',
            taskRevision: '26',
            dockerId:
              'ea32192c8553fbff06c9340478a2ff089b2bb5646fb718b4ee206641c9086d66',
            logGroupNames: ['/ecs/metadata'],
            logGroupArns: [
              'arn:aws:logs:us-west-2:111122223333:log-group:/ecs/metadata',
            ],
            logStreamNames: ['ecs/curl/8f03e41243824aea923aca126495f665'],
            logStreamArns: [
              'arn:aws:logs:us-west-2:111122223333:log-group:/ecs/metadata:log-stream:ecs/curl/8f03e41243824aea923aca126495f665',
            ],
          });
        });
      });

      describe('on Ec2 in GovCloud', () => {
        describe('with AWS CloudWatch as log driver', () => {
          generateLaunchTypeTests(
            {
              accountId: '111122223333',
              region: 'us-gov-west-1',
              clusterArn:
                'arn:aws-us-gov:ecs:us-gov-west-1:111122223333:cluster/default',
              containerArn:
                'arn:aws-us-gov:ecs:us-gov-west-1:111122223333:container/0206b271-b33f-47ab-86c6-a0ba208a70a9',
              launchType: 'ec2',
              taskArn:
                'arn:aws-us-gov:ecs:us-gov-west-1:111122223333:task/default/158d1c8083dd49d6b527399fd6414f5c',
              taskFamily: 'curltest',
              taskRevision: '26',
              dockerId:
                'ea32192c8553fbff06c9340478a2ff089b2bb5646fb718b4ee206641c9086d66',
              logGroupNames: ['/ecs/metadata'],
              logGroupArns: [
                'arn:aws-us-gov:logs:us-gov-west-1:111122223333:log-group:/ecs/metadata',
              ],
              logStreamNames: ['ecs/curl/8f03e41243824aea923aca126495f665'],
              logStreamArns: [
                'arn:aws-us-gov:logs:us-gov-west-1:111122223333:log-group:/ecs/metadata:log-stream:ecs/curl/8f03e41243824aea923aca126495f665',
              ],
            },
            '-govcloud'
          );
        });
      });

      describe('on Fargate', () => {
        describe('with AWS CloudWatch as log driver', () => {
          generateLaunchTypeTests({
            accountId: '111122223333',
            region: 'us-west-2',
            zone: 'us-west-2a',
            clusterArn: 'arn:aws:ecs:us-west-2:111122223333:cluster/default',
            containerArn:
              'arn:aws:ecs:us-west-2:111122223333:container/05966557-f16c-49cb-9352-24b3a0dcd0e1',
            launchType: 'fargate',
            taskArn:
              'arn:aws:ecs:us-west-2:111122223333:task/default/e9028f8d5d8e4f258373e7b93ce9a3c3',
            taskFamily: 'curltest',
            taskRevision: '3',
            dockerId: 'cd189a933e5849daa93386466019ab50-2495160603',
            logGroupNames: ['/ecs/containerlogs'],
            logGroupArns: [
              'arn:aws:logs:us-west-2:111122223333:log-group:/ecs/containerlogs',
            ],
            logStreamNames: ['ecs/curl/cd189a933e5849daa93386466019ab50'],
            logStreamArns: [
              'arn:aws:logs:us-west-2:111122223333:log-group:/ecs/containerlogs:log-stream:ecs/curl/cd189a933e5849daa93386466019ab50',
            ],
          });
        });

        describe('with AWS Firelens as log driver', () => {
          generateLaunchTypeTests(
            {
              clusterArn: 'arn:aws:ecs:us-west-2:111122223333:cluster/default',
              containerArn:
                'arn:aws:ecs:us-west-2:111122223333:container/05966557-f16c-49cb-9352-24b3a0dcd0e1',
              launchType: 'fargate',
              taskArn:
                'arn:aws:ecs:us-west-2:111122223333:task/default/e9028f8d5d8e4f258373e7b93ce9a3c3',
              taskFamily: 'curltest',
              taskRevision: '3',
              dockerId: 'cd189a933e5849daa93386466019ab50-2495160603',
              logGroupNames: undefined,
              logGroupArns: undefined,
              logStreamNames: undefined,
              logStreamArns: undefined,
            },
            '-logsfirelens'
          );
        });
      });
    });

    describe('when failing to fetch metadata', async () => {
      const error = new Error('ERROR');

      beforeEach(() => {
        sinon.stub(AwsEcsDetector, '_getUrlAsJson' as any).rejects(error);
      });

      it('should return empty resource if when there is an error', async () => {
        const resource = detectResources({ detectors: [awsEcsDetector] });
        await resource.waitForAsyncAttributes?.();

        assert.deepStrictEqual(resource.attributes, {});
      });
    });
  });

  describe('Container ID extraction', () => {
    const testMetadataUri = 'http://169.254.170.2/v4/test';
    const testHostname = 'test-hostname';
    let readStub: sinon.SinonStub;

    beforeEach(() => {
      process.env.ECS_CONTAINER_METADATA_URI_V4 = testMetadataUri;
    });

    afterEach(() => {
      sinon.restore();
    });

    function setupMocks(cgroupData: string) {
      sinon.stub(os, 'hostname').returns(testHostname);
      readStub = sinon
        .stub(AwsEcsDetector, 'readFileAsync' as any)
        .resolves(cgroupData);
    }

    function setupMetadataNock(dockerId?: unknown) {
      return nock('http://169.254.170.2:80')
        .persist(false)
        .get('/v4/test')
        .reply(200, {
          ContainerARN: 'arn:aws:ecs:us-west-2:111122223333:container/test',
          ...(dockerId !== undefined && { DockerId: dockerId }),
        })
        .get('/v4/test/task')
        .reply(200, {
          TaskARN: 'arn:aws:ecs:us-west-2:111122223333:task/default/test',
          Family: 'test-family',
          Revision: '1',
          Cluster: 'test-cluster',
          LaunchType: 'FARGATE',
        });
    }

    it('should extract full container ID from new ECS Fargate format', async () => {
      const taskId = 'c23e5f76c09d438aa1824ca4058bdcab';
      const containerId = '1234567890abcdef';
      const cgroupData = `/ecs/${taskId}/${taskId}-${containerId}`;

      setupMocks(cgroupData);
      const nockScope = setupMetadataNock();

      const resource = detectResources({ detectors: [awsEcsDetector] });
      await resource.waitForAsyncAttributes?.();

      sinon.assert.calledOnce(readStub);
      assert.ok(resource);
      assertEcsResource(resource, {});
      assertContainerResource(resource, {
        name: testHostname,
        id: `${taskId}-${containerId}`,
      });

      nockScope.done();
    });

    it('should handle backward compatibility with legacy format', async () => {
      const legacyContainerId =
        'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklm';

      setupMocks(legacyContainerId);
      const nockScope = setupMetadataNock();

      const resource = detectResources({ detectors: [awsEcsDetector] });
      await resource.waitForAsyncAttributes?.();

      sinon.assert.calledOnce(readStub);
      assert.ok(resource);
      assertEcsResource(resource, {});
      assertContainerResource(resource, {
        name: testHostname,
        id: 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklm',
      });

      nockScope.done();
    });

    it('should extract container ID from Docker format cgroup', async () => {
      const dockerContainerId =
        'a4d00c9dd675d67f866c786181419e1b44832d4696780152e61afd44a3e02856';
      const cgroupData = `1:blkio:/docker/${dockerContainerId}
2:cpu:/docker/${dockerContainerId}
3:cpuacct:/docker/${dockerContainerId}`;

      setupMocks(cgroupData);
      const nockScope = setupMetadataNock();

      const resource = detectResources({ detectors: [awsEcsDetector] });
      await resource.waitForAsyncAttributes?.();

      sinon.assert.calledOnce(readStub);
      assert.ok(resource);
      assertEcsResource(resource, {});
      assertContainerResource(resource, {
        name: testHostname,
        id: dockerContainerId,
      });

      nockScope.done();
    });

    it('should extract container ID from mixed ECS and Docker format cgroup', async () => {
      const taskId = '447438d8540d49dca93b4f0a488ebe90';
      const containerId = `${taskId}-1364044452`;
      const cgroupData = `11:memory:/ecs/${taskId}/${containerId}
10:devices:/ecs/${taskId}/${containerId}
9:freezer:/ecs/${taskId}/${containerId}
8:blkio:/ecs/${taskId}/${containerId}
7:perf_event:/ecs/${taskId}/${containerId}
6:net_cls,net_prio:/ecs/${taskId}/${containerId}
5:cpuset:/ecs/${taskId}/${containerId}
4:pids:/ecs/${taskId}/${containerId}
3:hugetlb:/ecs/${taskId}/${containerId}
2:cpu,cpuacct:/ecs/${taskId}/${containerId}
1:name=systemd:/ecs/${taskId}/${containerId}`;

      setupMocks(cgroupData);
      const nockScope = setupMetadataNock();

      const resource = detectResources({ detectors: [awsEcsDetector] });
      await resource.waitForAsyncAttributes?.();

      sinon.assert.calledOnce(readStub);
      assert.ok(resource);
      assertEcsResource(resource, {});
      assertContainerResource(resource, {
        name: testHostname,
        id: containerId,
      });

      nockScope.done();
    });

    describe('metadata DockerId fallback', () => {
      const ec2DockerId =
        'ea32192c8553fbff06c9340478a2ff089b2bb5646fb718b4ee206641c9086d66';
      const fargateDockerId = 'cd189a933e5849daa93386466019ab50-2495160603';

      async function detectContainerId(cgroupData: string, dockerId?: unknown) {
        setupMocks(cgroupData);
        const nockScope = setupMetadataNock(dockerId);

        const resource = detectResources({ detectors: [awsEcsDetector] });
        await resource.waitForAsyncAttributes?.();
        nockScope.done();

        assertEcsResource(resource, {});
        return resource.attributes[ATTR_CONTAINER_ID];
      }

      it('should prefer the cgroup container ID over a different DockerId', async () => {
        const taskId = '447438d8540d49dca93b4f0a488ebe90';
        const containerId = `${taskId}-1364044452`;

        assert.strictEqual(
          await detectContainerId(`/ecs/${taskId}/${containerId}`, ec2DockerId),
          containerId
        );
      });

      it('should use DockerId when cgroup v2 has no container ID', async () => {
        assert.strictEqual(
          await detectContainerId('0::/', ec2DockerId),
          ec2DockerId
        );
      });

      it('should use a Fargate-style DockerId when cgroup v2 has no container ID', async () => {
        assert.strictEqual(
          await detectContainerId('0::/', fargateDockerId),
          fargateDockerId
        );
      });

      it('should leave container ID unset when DockerId is missing', async () => {
        assert.strictEqual(await detectContainerId('0::/'), undefined);
      });

      for (const [label, dockerId] of [
        ['empty', ''],
        ['null', null],
        ['not a string', 12345],
      ] as const) {
        it(`should leave container ID unset when DockerId is ${label}`, async () => {
          assert.strictEqual(
            await detectContainerId('0::/', dockerId),
            undefined
          );
        });
      }
    });
  });
});

/*
 * Copyright The OpenTelemetry Authors
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as sinon from 'sinon';
import * as metadata from 'gcp-metadata';

import { diag } from '@opentelemetry/api';
import { gcpDetector } from '../../src/';
import { detectResources, Resource } from '@opentelemetry/resources';
import * as assert from 'assert';

async function detectAndWait(): Promise<Resource> {
  const resource = detectResources({ detectors: [gcpDetector] });
  await resource.waitForAsyncAttributes?.();
  return resource;
}

describe('gcpDetector', () => {
  let metadataStub: sinon.SinonStubbedInstance<typeof metadata>;
  let envStub: NodeJS.ProcessEnv;
  beforeEach(() => {
    metadataStub = sinon.stub(metadata);
    metadataStub.isAvailable.resolves(true);
    metadataStub.project.withArgs('project-id').resolves('fake-project-id');

    envStub = sinon.replace(process, 'env', {});
  });

  afterEach(() => {
    sinon.restore();
  });

  it('returns empty resource when metadata server is not available', async () => {
    metadataStub.isAvailable.resolves(false);
    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {});
  });

  describe('detects a GKE resource', () => {
    beforeEach(() => {
      envStub.KUBERNETES_SERVICE_HOST = 'fake-service-host';
      metadataStub.instance
        .withArgs('id')
        .resolves(12345)

        .withArgs('attributes/cluster-name')
        .resolves('fake-cluster-name');
    });

    it('zonal', async () => {
      metadataStub.instance
        .withArgs('attributes/cluster-location')
        .resolves('us-east4-b');
      const resource = await detectAndWait();
      assert.deepStrictEqual(resource.attributes, {
        'cloud.account.id': 'fake-project-id',
        'cloud.availability_zone': 'us-east4-b',
        'cloud.platform': 'gcp_kubernetes_engine',
        'cloud.provider': 'gcp',
        'host.id': '12345',
        'k8s.cluster.name': 'fake-cluster-name',
      });
    });

    it('regional', async () => {
      metadataStub.instance
        .withArgs('attributes/cluster-location')
        .resolves('us-east4');
      const resource = await detectAndWait();
      assert.deepStrictEqual(resource.attributes, {
        'cloud.account.id': 'fake-project-id',
        'cloud.platform': 'gcp_kubernetes_engine',
        'cloud.provider': 'gcp',
        'cloud.region': 'us-east4',
        'host.id': '12345',
        'k8s.cluster.name': 'fake-cluster-name',
      });
    });
  });

  describe('detects a GCE resource', () => {
    beforeEach(() => {
      metadataStub.instance
        .withArgs('id')
        .resolves(12345)

        .withArgs('machine-type')
        .resolves('fake-machine-type')

        .withArgs('name')
        .resolves('fake-name')

        .withArgs('hostname')
        .resolves('fake-name.us-east4-b.c.fake-project-id.internal')

        .withArgs('zone')
        .resolves('projects/233510669999/zones/us-east4-b')

        .withArgs('attributes/created-by')
        .rejects(new Error('not found'));
    });

    it('standalone VM', async () => {
      const resource = await detectAndWait();
      assert.deepStrictEqual(resource.attributes, {
        'cloud.account.id': 'fake-project-id',
        'cloud.availability_zone': 'us-east4-b',
        'cloud.platform': 'gcp_compute_engine',
        'cloud.provider': 'gcp',
        'cloud.region': 'us-east4',
        'gcp.gce.instance.hostname':
          'fake-name.us-east4-b.c.fake-project-id.internal',
        'gcp.gce.instance.name': 'fake-name',
        'host.id': '12345',
        'host.name': 'fake-name',
        'host.type': 'fake-machine-type',
      });
    });

    it('standalone VM without hostname', async () => {
      metadataStub.instance
        .withArgs('hostname')
        .rejects(new Error('not found'));

      const resource = await detectAndWait();
      assert.deepStrictEqual(resource.attributes, {
        'cloud.account.id': 'fake-project-id',
        'cloud.availability_zone': 'us-east4-b',
        'cloud.platform': 'gcp_compute_engine',
        'cloud.provider': 'gcp',
        'cloud.region': 'us-east4',
        'gcp.gce.instance.name': 'fake-name',
        'host.id': '12345',
        'host.name': 'fake-name',
        'host.type': 'fake-machine-type',
      });
    });

    it('zonal MIG', async () => {
      metadataStub.instance
        .withArgs('attributes/created-by')
        .resolves(
          'projects/233510669999/zones/us-east4-b/instanceGroupManagers/my-zonal-mig'
        );

      const resource = await detectAndWait();
      assert.deepStrictEqual(resource.attributes, {
        'cloud.account.id': 'fake-project-id',
        'cloud.availability_zone': 'us-east4-b',
        'cloud.platform': 'gcp_compute_engine',
        'cloud.provider': 'gcp',
        'cloud.region': 'us-east4',
        'gcp.gce.instance.hostname':
          'fake-name.us-east4-b.c.fake-project-id.internal',
        'gcp.gce.instance.name': 'fake-name',
        'gcp.gce.instance_group_manager.name': 'my-zonal-mig',
        'gcp.gce.instance_group_manager.zone': 'us-east4-b',
        'host.id': '12345',
        'host.name': 'fake-name',
        'host.type': 'fake-machine-type',
      });
    });

    it('regional MIG', async () => {
      metadataStub.instance
        .withArgs('attributes/created-by')
        .resolves(
          'projects/233510669999/regions/us-east4/instanceGroupManagers/my-regional-mig'
        );

      const resource = await detectAndWait();
      assert.deepStrictEqual(resource.attributes, {
        'cloud.account.id': 'fake-project-id',
        'cloud.availability_zone': 'us-east4-b',
        'cloud.platform': 'gcp_compute_engine',
        'cloud.provider': 'gcp',
        'cloud.region': 'us-east4',
        'gcp.gce.instance.hostname':
          'fake-name.us-east4-b.c.fake-project-id.internal',
        'gcp.gce.instance.name': 'fake-name',
        'gcp.gce.instance_group_manager.name': 'my-regional-mig',
        'gcp.gce.instance_group_manager.region': 'us-east4',
        'host.id': '12345',
        'host.name': 'fake-name',
        'host.type': 'fake-machine-type',
      });
    });
  });

  it('detects a Cloud Run resource', async () => {
    envStub.K_CONFIGURATION = 'fake-configuration';
    envStub.K_SERVICE = 'fake-service';
    envStub.K_REVISION = 'fake-revision';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.platform': 'gcp_cloud_run',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'cloud.resource_id':
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/services/fake-service',
      'faas.instance': '12345',
      'faas.name': 'fake-service',
      'faas.version': 'fake-revision',
    });
  });

  it('detects a Cloud Run Job resource', async () => {
    envStub.CLOUD_RUN_JOB = 'fake-job';
    envStub.CLOUD_RUN_EXECUTION = 'fake-execution';
    envStub.CLOUD_RUN_TASK_INDEX = '0';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.platform': 'gcp_cloud_run',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'cloud.resource_id':
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/jobs/fake-job',
      'faas.instance': '12345',
      'faas.name': 'fake-job',
      'gcp.cloud_run.job.execution': 'fake-execution',
      'gcp.cloud_run.job.task_index': 0,
    });
  });

  it('detects a Cloud Run Job resource with missing optional attributes without detector warnings', async () => {
    const warnSpy = sinon.spy(diag, 'warn');
    envStub.CLOUD_RUN_JOB = 'fake-job';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = detectResources({ detectors: [gcpDetector] });
    await resource.waitForAsyncAttributes?.();
    assert.strictEqual(warnSpy.callCount, 0);
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.platform': 'gcp_cloud_run',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'cloud.resource_id':
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/jobs/fake-job',
      'faas.instance': '12345',
      'faas.name': 'fake-job',
    });
  });

  it('detects a Cloud Run Job resource and omits invalid task index', async () => {
    envStub.CLOUD_RUN_JOB = 'fake-job';
    envStub.CLOUD_RUN_TASK_INDEX = 'invalid';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.platform': 'gcp_cloud_run',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'cloud.resource_id':
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/jobs/fake-job',
      'faas.instance': '12345',
      'faas.name': 'fake-job',
    });
  });

  it('detects a Cloud Run Worker Pool resource', async () => {
    envStub.CLOUD_RUN_WORKER_POOL = 'fake-worker-pool';
    envStub.CLOUD_RUN_REVISION = 'fake-worker-pool-00001';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.platform': 'gcp_cloud_run',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'cloud.resource_id':
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/workerPools/fake-worker-pool',
      'faas.instance': '12345',
      'faas.name': 'fake-worker-pool',
      'faas.version': 'fake-worker-pool-00001',
    });
  });

  it('detects a Cloud Run Worker Pool resource without optional revision without detector warnings', async () => {
    const warnSpy = sinon.spy(diag, 'warn');
    envStub.CLOUD_RUN_WORKER_POOL = 'fake-worker-pool';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = await detectAndWait();
    assert.strictEqual(warnSpy.callCount, 0);
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.platform': 'gcp_cloud_run',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'cloud.resource_id':
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/workerPools/fake-worker-pool',
      'faas.instance': '12345',
      'faas.name': 'fake-worker-pool',
    });
  });

  it('detects a Cloud Run Instance resource', async () => {
    envStub.CLOUD_RUN_INSTANCE = 'fake-instance';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.platform': 'gcp_cloud_run',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'cloud.resource_id':
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/instances/fake-instance',
      'faas.instance': '12345',
      'faas.name': 'fake-instance',
    });
  });

  it('detects a Cloud Functions resource', async () => {
    envStub.FUNCTION_TARGET = 'fake-function-target';
    envStub.K_SERVICE = 'fake-service';
    envStub.K_REVISION = 'fake-revision';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.platform': 'gcp_cloud_functions',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'faas.instance': '12345',
      'faas.name': 'fake-service',
      'faas.version': 'fake-revision',
    });
  });

  it('omits cloud.resource_id for Cloud Functions 1st gen with normalized K_SERVICE', async () => {
    envStub.FUNCTION_TARGET = 'my_Function';
    envStub.K_SERVICE = 'my-function';
    envStub.K_REVISION = '1';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.platform': 'gcp_cloud_functions',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'faas.instance': '12345',
      'faas.name': 'my-function',
      'faas.version': '1',
    });
    assert.strictEqual(resource.attributes['cloud.resource_id'], undefined);
  });

  it('detects Cloud Functions 2nd gen / Cloud Run functions as Cloud Run when K_CONFIGURATION is set', async () => {
    envStub.FUNCTION_TARGET = 'my_Function';
    envStub.K_CONFIGURATION = 'my-function';
    envStub.K_SERVICE = 'my-function';
    envStub.K_REVISION = 'my-function-00001-abc';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.platform': 'gcp_cloud_run',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'cloud.resource_id':
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/services/my-function',
      'faas.instance': '12345',
      'faas.name': 'my-function',
      'faas.version': 'my-function-00001-abc',
    });
  });

  describe('prefers platform-guaranteed env vars over FUNCTION_TARGET', () => {
    beforeEach(() => {
      envStub.FUNCTION_TARGET = 'fake-function-target';
      envStub.K_SERVICE = 'fake-service';
      envStub.K_REVISION = 'fake-revision';
      metadataStub.instance
        .withArgs('id')
        .resolves(12345)

        .withArgs('region')
        .resolves('projects/233510669999/regions/us-east4')

        .withArgs('zone')
        .resolves('projects/233510669999/zones/us-east4-b');
    });

    it('prefers Cloud Run Job over Cloud Functions', async () => {
      envStub.CLOUD_RUN_JOB = 'fake-job';
      const resource = await detectAndWait();
      assert.strictEqual(
        resource.attributes['cloud.platform'],
        'gcp_cloud_run'
      );
      assert.strictEqual(
        resource.attributes['cloud.resource_id'],
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/jobs/fake-job'
      );
      assert.strictEqual(resource.attributes['faas.version'], undefined);
    });

    it('prefers Cloud Run Worker Pool over Cloud Functions', async () => {
      envStub.CLOUD_RUN_WORKER_POOL = 'fake-worker-pool';
      const resource = await detectAndWait();
      assert.strictEqual(
        resource.attributes['cloud.platform'],
        'gcp_cloud_run'
      );
      assert.strictEqual(
        resource.attributes['cloud.resource_id'],
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/workerPools/fake-worker-pool'
      );
      assert.strictEqual(resource.attributes['faas.version'], undefined);
    });

    it('prefers Cloud Run Instance over Cloud Functions', async () => {
      envStub.CLOUD_RUN_INSTANCE = 'fake-instance';
      const resource = await detectAndWait();
      assert.strictEqual(
        resource.attributes['cloud.platform'],
        'gcp_cloud_run'
      );
      assert.strictEqual(
        resource.attributes['cloud.resource_id'],
        '//run.googleapis.com/projects/fake-project-id/locations/us-east4/instances/fake-instance'
      );
      assert.strictEqual(resource.attributes['faas.version'], undefined);
    });

    it('prefers App Engine over Cloud Functions', async () => {
      envStub.GAE_SERVICE = 'fake-gae-service';
      envStub.GAE_VERSION = 'fake-gae-version';
      envStub.GAE_INSTANCE = 'fake-gae-instance';
      const resource = await detectAndWait();
      assert.strictEqual(
        resource.attributes['cloud.platform'],
        'gcp_app_engine'
      );
      assert.strictEqual(resource.attributes['cloud.resource_id'], undefined);
    });
  });

  it('falls back to GCE when FUNCTION_TARGET is set without K_SERVICE', async () => {
    envStub.FUNCTION_TARGET = 'fake-function-target';
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('machine-type')
      .resolves('fake-machine-type')

      .withArgs('name')
      .resolves('fake-name')

      .withArgs('hostname')
      .resolves('fake-name.us-east4-b.c.fake-project-id.internal')

      .withArgs('zone')
      .resolves('projects/233510669999/zones/us-east4-b')

      .withArgs('attributes/created-by')
      .rejects(new Error('not found'));

    const resource = await detectAndWait();
    assert.strictEqual(
      resource.attributes['cloud.platform'],
      'gcp_compute_engine'
    );
  });

  it('omits cloud.resource_id when project ID, region, or name is empty', async () => {
    envStub.K_CONFIGURATION = 'fake-configuration';
    envStub.K_SERVICE = 'fake-service';
    envStub.K_REVISION = 'fake-revision';
    metadataStub.project.withArgs('project-id').resolves('');
    metadataStub.instance
      .withArgs('id')
      .resolves(12345)

      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    let resource = await detectAndWait();
    assert.strictEqual(resource.attributes['cloud.resource_id'], undefined);

    metadataStub.project.withArgs('project-id').resolves('fake-project-id');
    metadataStub.instance
      .withArgs('region')
      .resolves('projects/233510669999/regions/');

    resource = await detectAndWait();
    assert.strictEqual(resource.attributes['cloud.resource_id'], undefined);

    delete envStub.K_CONFIGURATION;
    delete envStub.K_SERVICE;
    delete envStub.K_REVISION;
    envStub.CLOUD_RUN_JOB = '';
    metadataStub.instance
      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    resource = await detectAndWait();
    assert.strictEqual(resource.attributes['cloud.resource_id'], undefined);

    delete envStub.CLOUD_RUN_JOB;
    envStub.CLOUD_RUN_WORKER_POOL = '';
    resource = await detectAndWait();
    assert.strictEqual(resource.attributes['cloud.platform'], 'gcp_cloud_run');
    assert.strictEqual(resource.attributes['faas.name'], '');
    assert.strictEqual(resource.attributes['cloud.resource_id'], undefined);

    delete envStub.CLOUD_RUN_WORKER_POOL;
    envStub.CLOUD_RUN_INSTANCE = '';
    resource = await detectAndWait();
    assert.strictEqual(resource.attributes['cloud.platform'], 'gcp_cloud_run');
    assert.strictEqual(resource.attributes['faas.name'], '');
    assert.strictEqual(resource.attributes['cloud.resource_id'], undefined);
  });

  it('detects a App Engine Standard resource', async () => {
    envStub.GAE_ENV = 'standard';
    envStub.GAE_SERVICE = 'fake-service';
    envStub.GAE_VERSION = 'fake-version';
    envStub.GAE_INSTANCE = 'fake-instance';
    metadataStub.instance.withArgs('zone').resolves('us-east4-b');
    metadataStub.instance
      .withArgs('region')
      .resolves('projects/233510669999/regions/us-east4');

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.availability_zone': 'us-east4-b',
      'cloud.platform': 'gcp_app_engine',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'faas.instance': 'fake-instance',
      'faas.name': 'fake-service',
      'faas.version': 'fake-version',
    });
  });

  it('detects a App Engine Flex resource', async () => {
    envStub.GAE_SERVICE = 'fake-service';
    envStub.GAE_VERSION = 'fake-version';
    envStub.GAE_INSTANCE = 'fake-instance';
    metadataStub.instance
      .withArgs('zone')
      .resolves('projects/233510669999/zones/us-east4-b');

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {
      'cloud.account.id': 'fake-project-id',
      'cloud.availability_zone': 'us-east4-b',
      'cloud.platform': 'gcp_app_engine',
      'cloud.provider': 'gcp',
      'cloud.region': 'us-east4',
      'faas.instance': 'fake-instance',
      'faas.name': 'fake-service',
      'faas.version': 'fake-version',
    });
  });

  it('detects empty resource when nothing else can be detected', async () => {
    // gcp-metadata throws when it can't access the metadata server
    metadataStub.instance.rejects();
    metadataStub.project.rejects();

    const resource = await detectAndWait();
    assert.deepStrictEqual(resource.attributes, {});
  });
});

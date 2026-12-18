/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import {
  DB_SYSTEM_NAME_VALUE_MARIADB,
  DB_SYSTEM_NAME_VALUE_MYSQL,
} from '@opentelemetry/semantic-conventions';
import { getDbSystemName } from '../src/utils';

describe('utils', () => {
  describe('getDbSystemName', () => {
    it('should return mariadb when serverVersion indicates MariaDB', () => {
      assert.strictEqual(
        getDbSystemName({
          _handshakePacket: {
            serverVersion: '11.3.2-MariaDB-1:11.3.2+maria~ubu2204',
          },
        }),
        DB_SYSTEM_NAME_VALUE_MARIADB
      );
      assert.strictEqual(
        getDbSystemName({
          _handshakePacket: {
            serverVersion: '5.5.5-10.11.6-MariaDB',
          },
        }),
        DB_SYSTEM_NAME_VALUE_MARIADB
      );
      assert.strictEqual(
        getDbSystemName({
          _handshakePacket: {
            serverVersion: '10.6.14-mariadb',
          },
        }),
        DB_SYSTEM_NAME_VALUE_MARIADB
      );
    });

    it('should return mysql when serverVersion is MySQL or missing', () => {
      assert.strictEqual(
        getDbSystemName({
          _handshakePacket: { serverVersion: '8.0.36' },
        }),
        DB_SYSTEM_NAME_VALUE_MYSQL
      );
      assert.strictEqual(
        getDbSystemName({
          _handshakePacket: { serverVersion: '5.7.44' },
        }),
        DB_SYSTEM_NAME_VALUE_MYSQL
      );
      assert.strictEqual(
        getDbSystemName({ _handshakePacket: null }),
        DB_SYSTEM_NAME_VALUE_MYSQL
      );
      assert.strictEqual(getDbSystemName({}), DB_SYSTEM_NAME_VALUE_MYSQL);
      assert.strictEqual(
        getDbSystemName(undefined),
        DB_SYSTEM_NAME_VALUE_MYSQL
      );
    });
  });
});

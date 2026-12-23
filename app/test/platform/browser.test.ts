// The web build in a plain browser (no bridge, or a bridge of another version): sample vault and
// env sets, the link key in site storage with its notice, no files, no owner check.
import { Platform } from '../native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DECK_BRIDGE_GLOBAL, DECK_BRIDGE_VERSION } from '../../src/platform/deckBridge';

Platform.OS = 'web';
// A deck of another version shows samples rather than writing in a shape its main process won't read.
(globalThis as Record<string, unknown>)[DECK_BRIDGE_GLOBAL] = { version: DECK_BRIDGE_VERSION + 1 };

/* eslint-disable @typescript-eslint/no-require-imports */
const { device } = require('../../src/platform/device') as typeof import('../../src/platform/device');
const { isMockVault } = require('../../src/auth/useVault') as typeof import('../../src/auth/useVault');
const { deviceLinkKey, keyIsInBrowserStorage } = require('../../src/net/linkIdentity') as typeof import('../../src/net/linkIdentity');
const AsyncStorage = require('@react-native-async-storage/async-storage') as { getItem(key: string): Promise<string | null> };
/* eslint-enable @typescript-eslint/no-require-imports */

describe('the runtime in a plain browser', () => {
  it('serves samples and keeps the link key in site storage, as before', async () => {
    assert.equal(device.runtime, 'browser');
    assert.equal(isMockVault, true);
    assert.equal(keyIsInBrowserStorage, true);
    await deviceLinkKey();
    assert.notEqual(await AsyncStorage.getItem('authdeck_link_v1'), null);
    assert.equal(await device.secrets.protection(), 'browser-storage');
  });

  it('pairs as "AuthDeck in a browser" with no form, and has no files or owner check', async () => {
    assert.equal(device.identity.deviceName(), 'AuthDeck in a browser');
    assert.equal(device.identity.deviceForm(), undefined);
    await assert.rejects(device.files.readText('a.json'), /keeps no AuthDeck files/);
    await assert.rejects(device.owner.confirmOwner('Unlock'));
    assert.deepEqual(await device.owner.deviceAuth(), { hardware: false, enrolled: false, passcode: false, platform: 'web' });
  });
});

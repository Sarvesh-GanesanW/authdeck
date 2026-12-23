// A phone or tablet after the move to src/platform: the same secure-store names and options, the
// same files under the document folder, the same unlock prompt, the same device name and form.
import '../native';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'expo-secure-store') return { url: pathToFileURL(path.join(__dirname, '..', 'stubs', 'securestore.cjs')).href, format: 'commonjs', shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

/* eslint-disable @typescript-eslint/no-require-imports */
type SecureStoreStub = Record<string, unknown> & { __secure: Map<string, string>; WHEN_UNLOCKED_THIS_DEVICE_ONLY: number };
const secureStore = require('expo-secure-store') as SecureStoreStub;
const localAuth = require('expo-local-authentication') as Record<string, unknown> & { __state: { hardware: boolean; enrolled: boolean; level: number } };
const expoDevice = require('expo-device') as Record<string, unknown>;
const fileSystem = require('expo-file-system') as { root: string };

/** Every secure-store call the app makes, with its arguments. */
const secureCalls: { fn: string; args: unknown[] }[] = [];
for (const fn of ['getItemAsync', 'setItemAsync', 'deleteItemAsync']) {
  const original = secureStore[fn] as (...args: unknown[]) => Promise<unknown>;
  secureStore[fn] = (...args: unknown[]) => {
    secureCalls.push({ fn, args });
    return original(...args);
  };
}
/** The prompts asked, and what the next one answers. */
const prompts: unknown[] = [];
let nextPrompt: { success: true } | { success: false; error: string } = { success: true };
localAuth.authenticateAsync = async (options: unknown) => {
  prompts.push(options);
  const answer = nextPrompt;
  nextPrompt = { success: true };
  return answer;
};

const { device } = require('../../src/platform/device') as typeof import('../../src/platform/device');
const { nativePlatform } = require('../../src/platform/native') as typeof import('../../src/platform/native');
const secrets = require('../../src/auth/engine/secrets') as typeof import('../../src/auth/engine/secrets');
const { deviceLinkKey, keyIsInBrowserStorage } = require('../../src/net/linkIdentity') as typeof import('../../src/net/linkIdentity');
const { DeviceEnvStore } = require('../../src/auth/env/storage') as typeof import('../../src/auth/env/storage');
const { isMockVault } = require('../../src/auth/useVault') as typeof import('../../src/auth/useVault');
const { generateDeviceKeys } = require('../../src/vault/crypto') as typeof import('../../src/vault/crypto');
const { seededRandom } = require('../helpers') as typeof import('../helpers');
/* eslint-enable @typescript-eslint/no-require-imports */

const PHONE_OPTIONS = { keychainAccessible: secureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const documentPath = (...parts: string[]) => path.join(fileSystem.root, 'document', ...parts);

beforeEach(() => {
  secureCalls.length = 0;
  prompts.length = 0;
  Object.assign(localAuth.__state, { hardware: true, enrolled: true, level: 2 });
});

describe('the runtime on a phone', () => {
  it('is the native platform: the real vault and env engines, the link key in secure storage', () => {
    assert.equal(device, nativePlatform);
    assert.equal(device.runtime, 'native');
    assert.equal(isMockVault, false);
    assert.equal(keyIsInBrowserStorage, false);
  });
});

describe('secure storage on a phone', () => {
  it('every call names the same item and passes "when unlocked, this device only"', async () => {
    const random = seededRandom('native-secrets');
    const keys = generateDeviceKeys(random);
    await secrets.saveDeviceKeys(keys);
    assert.equal((await secrets.loadDeviceKeys())?.deviceId, keys.deviceId);
    const vaultId = 'V'.repeat(22);
    await secrets.saveEpochKeys(vaultId, { 1: new Uint8Array(32) });
    await secrets.forgetVaultSecrets(vaultId);
    await deviceLinkKey();
    const envStore = new DeviceEnvStore();
    await envStore.saveIdentity(keys);
    const setId = 'S'.repeat(22);
    await envStore.saveDataKeys(setId, { 1: new Uint8Array(32) });
    assert.deepEqual(Object.keys(await envStore.loadDataKeys(setId)), ['1']);

    const names = secureCalls.map((c) => `${c.fn} ${String(c.args[0])}`);
    for (const expected of [
      'setItemAsync authdeck_device_v1',
      'getItemAsync authdeck_device_v1',
      `setItemAsync authdeck_keys_${vaultId}`,
      `deleteItemAsync authdeck_keys_${vaultId}`,
      `deleteItemAsync authdeck_heads_${vaultId}`,
      `deleteItemAsync authdeck_epoch_${vaultId}`,
      `deleteItemAsync authdeck_own_head_${vaultId}`,
      'deleteItemAsync authdeck_device_v1',
      'getItemAsync authdeck_link_v1',
      'setItemAsync authdeck_link_v1',
      'setItemAsync authdeck_env_device_v1',
      `setItemAsync authdeck_env_keys_${setId}`,
      `getItemAsync authdeck_env_keys_${setId}`,
    ]) {
      assert.ok(names.includes(expected), `missing: ${expected}`);
    }
    for (const call of secureCalls) assert.deepEqual(call.args.at(-1), PHONE_OPTIONS, `${call.fn} ${String(call.args[0])}`);
    assert.ok(secureStore.__secure.has('authdeck_link_v1'), 'the link key is in secure storage');
  });

  it('a phone reports its storage as the device’s own', async () => {
    assert.equal(await device.secrets.protection(), 'device');
  });
});

describe('private files on a phone', () => {
  it('sit under the document folder at the paths the engine names', async () => {
    await device.files.writeText('authdeck-env-v1/abc.a.json', '{"gen":0}');
    assert.equal(fs.readFileSync(documentPath('authdeck-env-v1', 'abc.a.json'), 'utf8'), '{"gen":0}');
    await device.files.writeText('authdeck-vault-v1/v/log.1.jsonl', 'one\n');
    await device.files.writeText('authdeck-vault-v1/v/log.1.jsonl', 'two\n', { append: true });
    assert.equal(await device.files.readText('authdeck-vault-v1/v/log.1.jsonl'), 'one\ntwo\n');
    assert.equal(await device.files.readText('authdeck-vault-v1/v/missing.json'), null);
  });

  it('lists only files directly in a folder, and removes files and folders', async () => {
    await device.files.writeText('listing/a.json', 'a');
    await device.files.writeText('listing/inner/b.json', 'b');
    fs.writeFileSync(documentPath('listing', '.DS_Store'), '');
    assert.deepEqual((await device.files.list('listing')).sort(), ['a.json']);
    assert.deepEqual(await device.files.list('no-such-folder'), []);
    await device.files.remove('listing/a.json');
    await device.files.remove('listing/a.json');
    assert.equal(fs.existsSync(documentPath('listing', 'a.json')), false);
    await device.files.removeFolder('listing');
    assert.equal(fs.existsSync(documentPath('listing')), false);
  });

  it('refuses a path the deck would refuse, before touching the disk', async () => {
    await assert.rejects(device.files.writeText('../escape.json', 'x'), /refused a file path/);
    await assert.rejects(device.files.readText('a/b/c/d/e.json'), /too deep/);
    assert.equal(fs.existsSync(path.join(fileSystem.root, 'escape.json')), false);
  });

  it('the env store keeps its copies in authdeck-env-v1, as before', () => {
    assert.equal((new DeviceEnvStore() as unknown as { root: string }).root, 'authdeck-env-v1');
  });
});

describe('the unlock prompt on a phone', () => {
  it('asks LocalAuthentication with the same options, through secrets.ts', async () => {
    await secrets.confirmOwner('Unlock AuthDeck');
    assert.deepEqual(prompts, [{ promptMessage: 'Unlock AuthDeck', cancelLabel: 'Cancel', disableDeviceFallback: false }]);
  });

  it('says what went wrong in the same words', async () => {
    nextPrompt = { success: false, error: 'user_cancel' };
    await assert.rejects(secrets.confirmOwner('Unlock AuthDeck'), { message: 'Unlock was cancelled.' });
    nextPrompt = { success: false, error: 'authentication_failed' };
    await assert.rejects(secrets.confirmOwner('Unlock AuthDeck'), { message: "That didn't match. Try again." });
    nextPrompt = { success: false, error: 'something_new' };
    await assert.rejects(secrets.confirmOwner('Unlock AuthDeck'), { message: "Couldn't confirm it's you. Try again." });
  });

  it('a device with no screen lock is told to set one, and is never prompted', async () => {
    Object.assign(localAuth.__state, { hardware: false, enrolled: false, level: 0 });
    await assert.rejects(secrets.confirmOwner('Unlock AuthDeck'), { message: 'Set up Face ID or a passcode in your device settings to use app lock.' });
    assert.equal(prompts.length, 0);
    assert.equal(await secrets.canUseAppLock(), false);
  });

  it('reports what the device can authenticate with, and never throws', async () => {
    Object.assign(localAuth.__state, { hardware: true, enrolled: false, level: 1 });
    assert.deepEqual(await secrets.deviceAuth(), { hardware: true, enrolled: false, passcode: true, platform: 'ios' });
    const hasHardware = localAuth.hasHardwareAsync;
    localAuth.hasHardwareAsync = async () => {
      throw new Error('no module');
    };
    try {
      assert.deepEqual(await secrets.deviceAuth(), { hardware: false, enrolled: false, passcode: false, platform: 'ios' });
    } finally {
      localAuth.hasHardwareAsync = hasHardware;
    }
    assert.equal(await device.owner.needsPasscodeEntry(), false);
  });
});

describe('the device as a computer lists it', () => {
  it('is named and formed from expo-device, as pairing did', () => {
    const saved = { deviceName: expoDevice.deviceName, modelName: expoDevice.modelName, deviceType: expoDevice.deviceType };
    try {
      assert.equal(device.identity.deviceName(), 'Test phone');
      assert.equal(device.identity.deviceForm(), 'phone');
      Object.assign(expoDevice, { deviceName: null, deviceType: 2 });
      assert.equal(device.identity.deviceName(), 'Test');
      assert.equal(device.identity.deviceForm(), 'tablet');
      Object.assign(expoDevice, { modelName: null, deviceType: 0 });
      assert.equal(device.identity.deviceName(), 'AuthDeck tablet');
      assert.equal(device.identity.deviceForm(), undefined);
    } finally {
      Object.assign(expoDevice, saved);
    }
  });
});

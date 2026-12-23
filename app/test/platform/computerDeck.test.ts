// The app in the computer deck: the web build with a bridge from AuthDeck Agent's main process
// (here a fake, ./fakeBridge.ts). The real engine runs on it: link key, vault keys, the vault's
// local copy and env sets all go through the bridge, app lock goes to Touch ID or the deck
// passcode, and the deck pairs as "<computer> (computer deck)", a computer.
import { Platform } from '../native';
import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import { DECK_BRIDGE_GLOBAL, MAX_DECK_WRITE_BYTES } from '../../src/platform/deckBridge';
import { FakeDeckBridge } from './fakeBridge';

// The bridge is there before any app code runs, as the deck window's preload script puts it there.
const bridge = new FakeDeckBridge();
Platform.OS = 'web';
(globalThis as Record<string, unknown>)[DECK_BRIDGE_GLOBAL] = bridge;

/* eslint-disable @typescript-eslint/no-require-imports */
const { device } = require('../../src/platform/device') as typeof import('../../src/platform/device');
const deck = require('../../src/platform/computerDeck') as typeof import('../../src/platform/computerDeck');
const secrets = require('../../src/auth/engine/secrets') as typeof import('../../src/auth/engine/secrets');
const localCopy = require('../../src/auth/engine/localCopy') as typeof import('../../src/auth/engine/localCopy');
const { deviceLinkKey, keyIsInBrowserStorage } = require('../../src/net/linkIdentity') as typeof import('../../src/net/linkIdentity');
const { DeviceEnvStore } = require('../../src/auth/env/storage') as typeof import('../../src/auth/env/storage');
const { isMockVault } = require('../../src/auth/useVault') as typeof import('../../src/auth/useVault');
const { generateDeviceKeys } = require('../../src/vault/crypto') as typeof import('../../src/vault/crypto');
const { seededRandom } = require('../helpers') as typeof import('../helpers');
const fakes = require('../env/fakes') as typeof import('../env/fakes');
const AsyncStorage = require('@react-native-async-storage/async-storage') as { getItem(key: string): Promise<string | null> };
/* eslint-enable @typescript-eslint/no-require-imports */

const SECRET = 'sk_live_deck_secret_7';

beforeEach(() => {
  bridge.protection = 'keychain';
  bridge.lockState = { touchId: true, passcodeSet: false, enabled: false, unlocked: false, passcodeBlockedUntil: null };
  bridge.confirmAnswers = [];
  bridge.confirmCalls.length = 0;
});
afterEach(fakes.disposeAll);

/** Everything the bridge holds, to look for a plain value. */
const bridgeText = () => [...bridge.fileTexts.values(), ...bridge.secretValues.values()].join('\n');

describe('the runtime in the computer deck', () => {
  it('is the computer deck: the real vault and env engines, nothing in browser storage', async () => {
    assert.equal(device.runtime, 'computer-deck');
    assert.equal(isMockVault, false);
    assert.equal(keyIsInBrowserStorage, false);
    await deviceLinkKey();
    assert.ok(bridge.secretValues.has('authdeck_link_v1'), 'the link key is sealed by the main process');
    assert.equal(await AsyncStorage.getItem('authdeck_link_v1'), null);
  });

  it('names itself after the computer and pairs as a computer', () => {
    assert.equal(device.identity.deviceName(), 'Studio Mac (computer deck)');
    assert.equal(device.identity.deviceForm(), 'computer');
  });

  it('asks the window to come forward for a request', async () => {
    await device.attention.request({ reason: 'env-release', title: 'acme-api', body: 'A computer asks for values.' });
    assert.deepEqual(bridge.attention.at(-1), { reason: 'env-release', title: 'acme-api', body: 'A computer asks for values.' });
  });
});

describe('vault keys and the local copy in the deck', () => {
  it('keeps the device keys sealed by the main process', async () => {
    const keys = generateDeviceKeys(seededRandom('deck-keys'));
    await secrets.saveDeviceKeys(keys);
    assert.ok(bridge.secretValues.has('authdeck_device_v1'));
    assert.equal((await secrets.loadDeviceKeys())?.deviceId, keys.deviceId);
  });

  it('while the deck is locked, vault keys are refused in plain words and the link key still reads', async () => {
    await secrets.saveDeviceKeys(generateDeviceKeys(seededRandom('deck-locked')));
    await deviceLinkKey();
    bridge.lockState = { ...bridge.lockState, enabled: true, unlocked: false };
    await assert.rejects(secrets.loadDeviceKeys(), { message: deck.DECK_LOCKED });
    assert.notEqual(await device.secrets.getItem('authdeck_link_v1'), null);
  });

  it('saves and loads the vault logs through the bridge, in pieces no larger than one write', async () => {
    const vaultId = 'D'.repeat(22);
    const A = 'A'.repeat(22);
    // Larger than one bridge write, with a character that takes four bytes in UTF-8.
    const big = Array.from({ length: 700 }, (_, i) => `{"n":${i},"pad":"${'é😀'.repeat(6000)}"}`);
    const logs = { [A]: big };
    await localCopy.saveLogs(vaultId, logs);
    const written = bridge.writes.filter((w) => w.path.startsWith(`authdeck-vault-v1/${vaultId}/`));
    assert.ok(written.some((w) => w.append), 'the log went in more than one write');
    for (const w of written) assert.ok(w.bytes <= MAX_DECK_WRITE_BYTES, `${w.path}: ${w.bytes} bytes in one write`);
    assert.deepEqual(await localCopy.loadLogs(vaultId), logs);

    await localCopy.saveLogs(vaultId, { [A]: [...big, '{"n":"next"}'] });
    assert.equal(bridge.writes.at(-2)?.append, true, 'a log that only grew is appended to');
    assert.deepEqual((await localCopy.loadLogs(vaultId))[A]?.at(-1), '{"n":"next"}');

    await localCopy.forgetLogs(vaultId);
    assert.deepEqual([...bridge.fileTexts.keys()].filter((p) => p.includes(vaultId)), []);
  });
});

describe('app lock in the deck', () => {
  it('reports Touch ID and the passcode as the device’s own unlock', async () => {
    bridge.lockState = { ...bridge.lockState, touchId: false, passcodeSet: true };
    assert.deepEqual(await secrets.deviceAuth(), { hardware: false, enrolled: false, passcode: true, platform: 'macos' });
    assert.equal(await secrets.canUseAppLock(), true);
    assert.equal(await device.owner.needsPasscodeEntry(), true);
  });

  it('asks Touch ID with no passcode when it can prompt', async () => {
    await secrets.confirmOwner('Unlock AuthDeck');
    assert.deepEqual(bridge.confirmCalls, [{ reason: 'Unlock AuthDeck' }]);
    assert.equal(await device.owner.needsPasscodeEntry(), false);
  });

  it('without Touch ID, takes the passcode from the deck’s passcode sheet', async () => {
    bridge.lockState = { ...bridge.lockState, touchId: false, passcodeSet: true };
    await assert.rejects(secrets.confirmOwner('Unlock AuthDeck'), { message: deck.DECK_PASSCODE_NEEDED });
    const asked: string[] = [];
    const said: (string | null)[] = [];
    const remove = deck.setDeckPasscodePrompt(async (reason, check) => {
      asked.push(reason);
      // A wrong try is said in the sheet, which stays open for the next one.
      said.push(await check('000000'));
      said.push(await check('271828'));
      return true;
    });
    bridge.confirmAnswers = [{ ok: false, failure: 'wrong-passcode' }];
    try {
      await secrets.confirmOwner('Unlock AuthDeck');
      assert.deepEqual(asked, ['Unlock AuthDeck']);
      assert.deepEqual(said, ["That passcode didn't match. Try again.", null]);
      assert.deepEqual(bridge.confirmCalls, [
        { reason: 'Unlock AuthDeck', passcode: '000000' },
        { reason: 'Unlock AuthDeck', passcode: '271828' },
      ]);
    } finally {
      remove();
    }
  });

  it('a passcode given directly is sent as it is', async () => {
    bridge.lockState = { ...bridge.lockState, touchId: true, passcodeSet: true };
    await device.owner.confirmOwner('Turn off app lock', '314159');
    assert.deepEqual(bridge.confirmCalls, [{ reason: 'Turn off app lock', passcode: '314159' }]);
  });

  it('says why an unlock failed', async () => {
    bridge.lockState = { ...bridge.lockState, touchId: false, passcodeSet: true };
    const remove = deck.setDeckPasscodePrompt(async () => false);
    try {
      await assert.rejects(secrets.confirmOwner('Unlock AuthDeck'), { message: 'Unlock was cancelled.' });
      assert.equal(bridge.confirmCalls.length, 0, 'a cancelled sheet sends nothing');
    } finally {
      remove();
    }
    bridge.confirmAnswers = [{ ok: false, failure: 'wrong-passcode' }];
    await assert.rejects(device.owner.confirmOwner('Unlock AuthDeck', '000000'), { message: "That passcode didn't match. Try again." });
    bridge.lockState = { ...bridge.lockState, touchId: false, passcodeSet: false };
    await assert.rejects(secrets.confirmOwner('Unlock AuthDeck'), { message: deck.DECK_NO_LOCK });
    const confirm = bridge.lock.confirm;
    (bridge.lock as { confirm: unknown }).confirm = async () => {
      throw new Error('[deck:storage-failed] IPC went away');
    };
    try {
      bridge.lockState = { ...bridge.lockState, touchId: true };
      await assert.rejects(secrets.confirmOwner('Unlock AuthDeck'), (err: Error) => !err.message.includes('[deck:') && /couldn't check it's you/.test(err.message));
    } finally {
      (bridge.lock as { confirm: unknown }).confirm = confirm;
    }
  });

  it('words a passcode pause in seconds or minutes', () => {
    const now = 1_000_000;
    assert.equal(deck.lockFailureWords({ ok: false, failure: 'blocked', blockedUntil: now + 30_000 }, now), 'Too many wrong passcodes. Try again in 30 seconds.');
    assert.equal(deck.lockFailureWords({ ok: false, failure: 'blocked', blockedUntil: now + 90_000 }, now), 'Too many wrong passcodes. Try again in 2 minutes.');
    assert.equal(deck.lockFailureWords({ ok: false, failure: 'blocked', blockedUntil: now + 400 }, now), 'Too many wrong passcodes. Try again in 1 second.');
    assert.equal(deck.lockFailureWords({ ok: false, failure: 'blocked' }, now), 'Too many wrong passcodes. Wait a moment, then try again.');
    assert.equal(deck.lockFailureWords({ ok: false, failure: 'cancelled' }, now), 'Unlock was cancelled.');
  });
});

describe('env sets in the deck', () => {
  it('keeps copies in the deck’s files and keys sealed, with no plain value anywhere, and reads them back', async () => {
    const store = new DeviceEnvStore();
    const r = await fakes.rig({ store: store as never, seed: 'deck-env', deviceForm: 'computer' });
    const setId = await fakes.createdSet(r, [{ name: 'API_KEY', value: SECRET }]);
    assert.ok([...bridge.fileTexts.keys()].some((p) => p.startsWith(`authdeck-env-v1/${setId}.`)));
    assert.ok(bridge.secretValues.has(`authdeck_env_keys_${setId}`));
    assert.ok(bridge.secretValues.has(`authdeck_env_trust_${setId}`));
    assert.ok(!bridgeText().includes(SECRET), 'a value sits in the bridge unsealed');

    const again = await fakes.rig({ store: new DeviceEnvStore() as never, device: r.device, computer: null, deviceForm: 'computer' });
    assert.equal(await again.engine.reveal(setId, 'API_KEY'), SECRET);
  });

  it('on a computer without a keyring, env keys are refused in plain words', async () => {
    bridge.protection = 'none';
    const store = new DeviceEnvStore();
    await assert.rejects(store.saveIdentity(generateDeviceKeys(seededRandom('no-keyring'))), { message: deck.DECK_NO_KEYRING });
    await assert.rejects(store.loadDataKeys('K'.repeat(22)), (err: Error) => err.message === deck.DECK_NO_KEYRING && !err.message.includes('[deck:'));
  });
});

describe('pieces of one write', () => {
  it('never splits a surrogate pair and joins back to the text', () => {
    const text = 'ab😀cd😀ef';
    for (const size of [1, 2, 3, 4, 5]) {
      const pieces = deck.writePieces(text, Math.max(2, size));
      assert.equal(pieces.join(''), text);
      for (const piece of pieces) assert.ok(!/[\ud800-\udbff]$/.test(piece), `a piece ends inside a pair: ${JSON.stringify(piece)}`);
    }
    assert.deepEqual(deck.writePieces(''), ['']);
  });
});

after(() => {
  delete (globalThis as Record<string, unknown>)[DECK_BRIDGE_GLOBAL];
});

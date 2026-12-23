import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { deckBridgeErrorCode } from '../src/shared/deckBridge.ts';
import { DeckLock, emptyLockRecord, parseLockRecord, type LockRecord } from '../src/main/deck/deckLock.ts';
import { DeckRecordFile } from '../src/main/deck/deckRecord.ts';
import { SealedJsonFile } from '../src/main/deck/sealedFile.ts';
import { DeckSecretStore } from '../src/main/deck/secretStore.ts';
import { fakeSealer, tempHome } from './deckHelpers.ts';

const TEST_COST = { N: 16, r: 8, p: 1 };
const PASSCODE = 'correct horse';
const NO_TOUCH_ID = { canPrompt: () => false, prompt: async () => undefined };

function paths(dir: string) {
  return { record: path.join(dir, 'secrets.bin'), legacyLock: path.join(dir, 'lock.bin') };
}

function startDeck(dir: string) {
  const record = new DeckRecordFile(paths(dir), fakeSealer);
  const lock = new DeckLock({ file: record.lock, touchId: NO_TOUCH_ID, cost: TEST_COST, now: () => 1_000_000 });
  const secrets = new DeckSecretStore({ file: record.secrets, protection: async () => 'keychain', isLocked: () => lock.isLocked() });
  return { lock, secrets };
}

async function writeSealed(file: string, value: unknown): Promise<void> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, await fakeSealer.seal(JSON.stringify(value)));
}

async function readSealed(file: string): Promise<{ format: number; secrets: Record<string, string>; lock: LockRecord }> {
  return JSON.parse(await fakeSealer.open(fs.readFileSync(file)));
}

/** The layout before the lock moved: secrets.bin a flat map, lock.bin with app lock on and a passcode. */
async function legacyDeck(dir: string): Promise<void> {
  await writeSealed(paths(dir).record, { authdeck_keys_a: 'the vault keys' });
  const lock = new DeckLock({ file: new SealedJsonFile<LockRecord>(paths(dir).legacyLock, fakeSealer, emptyLockRecord, parseLockRecord), touchId: NO_TOUCH_ID, cost: TEST_COST });
  await lock.setPasscode({ current: null, next: PASSCODE });
  await lock.setEnabled(true);
}

async function rejectsWith(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => deckBridgeErrorCode(err) === code);
}

describe('deck sealed record', () => {
  it('keeps the lock inside secrets.bin and writes no lock.bin', async () => {
    const dir = path.join(tempHome(), 'deck');
    const { lock, secrets } = startDeck(dir);
    await secrets.set('authdeck_keys_a', 'keys');
    await lock.setPasscode({ current: null, next: PASSCODE });
    const stored = await readSealed(paths(dir).record);
    assert.equal(stored.format, 2);
    assert.deepEqual(stored.secrets, { authdeck_keys_a: 'keys' });
    assert.ok(stored.lock.passcode, 'the passcode hash is in the record');
    assert.equal(fs.existsSync(paths(dir).legacyLock), false);
  });

  it('migrates an older lock.bin into the record on first read, then deletes it', async () => {
    const dir = path.join(tempHome(), 'deck');
    await legacyDeck(dir);
    const { lock, secrets } = startDeck(dir);
    await rejectsWith(secrets.get('authdeck_keys_a'), 'locked');
    assert.equal(fs.existsSync(paths(dir).legacyLock), false, 'lock.bin is gone');
    const stored = await readSealed(paths(dir).record);
    assert.equal(stored.lock.enabled, true);
    assert.deepEqual(stored.secrets, { authdeck_keys_a: 'the vault keys' });
    assert.deepEqual(await lock.confirm({ reason: 'x', passcode: PASSCODE }), { ok: true });
    assert.equal(await secrets.get('authdeck_keys_a'), 'the vault keys');
  });

  it('migrates an older deck with no lock.bin as app lock off', async () => {
    const dir = path.join(tempHome(), 'deck');
    await writeSealed(paths(dir).record, { authdeck_keys_a: 'k' });
    const { lock, secrets } = startDeck(dir);
    assert.equal(await secrets.get('authdeck_keys_a'), 'k');
    assert.deepEqual((await readSealed(paths(dir).record)).lock, emptyLockRecord());
    assert.equal((await lock.state()).enabled, false);
  });

  it('ignores and deletes a lock.bin found next to a record that has its lock', async () => {
    const dir = path.join(tempHome(), 'deck');
    await legacyDeck(dir);
    await startDeck(dir).lock.state();
    await writeSealed(paths(dir).legacyLock, emptyLockRecord());
    const { lock } = startDeck(dir);
    assert.equal((await lock.state()).enabled, true);
    assert.equal(fs.existsSync(paths(dir).legacyLock), false);
  });

  it('refuses everything when lock.bin to migrate is malformed or unreadable', async () => {
    for (const damage of [{ enabled: 'no' }, { ...emptyLockRecord(), failures: -1 }, 'not a record']) {
      const dir = path.join(tempHome(), 'deck');
      await writeSealed(paths(dir).record, { authdeck_keys_a: 'k' });
      await writeSealed(paths(dir).legacyLock, damage);
      const { lock, secrets } = startDeck(dir);
      await rejectsWith(secrets.get('authdeck_keys_a'), 'storage-damaged');
      await rejectsWith(lock.state(), 'storage-damaged');
      assert.equal(fs.existsSync(paths(dir).legacyLock), true, 'kept for a later try');
    }
    const dir = path.join(tempHome(), 'deck');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(paths(dir).legacyLock, 'not sealed JSON');
    await rejectsWith(startDeck(dir).secrets.get('authdeck_keys_a'), 'storage-damaged');
  });

  it('refuses everything when the record is malformed', async () => {
    const lock = emptyLockRecord();
    for (const damage of [
      { format: 2, secrets: {}, lock: null },
      { format: 2, secrets: {} },
      { format: 3, secrets: {}, lock },
      { format: 2, secrets: 'not-an-object', lock },
      { format: 2, secrets: { 'bad/name': 'x' }, lock },
      { format: 2, secrets: {}, lock: { ...lock, enabled: 'yes' } },
      { format: 2, secrets: {}, lock, extra: 1 },
      { authdeck_keys_a: 5 },
      [],
    ]) {
      const dir = path.join(tempHome(), 'deck');
      await writeSealed(paths(dir).record, damage);
      const deck = startDeck(dir);
      await rejectsWith(deck.secrets.get('authdeck_link_v1'), 'storage-damaged');
      await rejectsWith(deck.lock.state(), 'storage-damaged');
    }
  });

  it('migrates a legacy v1 file that contains a secret named format', async () => {
    const dir = path.join(tempHome(), 'deck');
    await writeSealed(paths(dir).record, { format: 'legacy-format-secret', authdeck_keys_a: 'k' });
    const { lock, secrets } = startDeck(dir);
    assert.equal(await secrets.get('format'), 'legacy-format-secret');
    assert.equal(await secrets.get('authdeck_keys_a'), 'k');
    assert.equal((await lock.state()).enabled, false);
    const stored = await readSealed(paths(dir).record);
    assert.equal(stored.format, 2);
    assert.equal(stored.secrets.format, 'legacy-format-secret');
  });

  it('does not write secrets.bin on read-only access of a fresh empty deck', async () => {
    const dir = path.join(tempHome(), 'deck');
    let sealCalls = 0;
    const countingSealer = {
      seal: async (text: string) => {
        sealCalls += 1;
        return fakeSealer.seal(text);
      },
      open: (sealed: Uint8Array) => fakeSealer.open(sealed),
    };
    const record = new DeckRecordFile(paths(dir), countingSealer);
    const lock = new DeckLock({ file: record.lock, touchId: NO_TOUCH_ID, cost: TEST_COST, now: () => 1_000_000 });
    const secrets = new DeckSecretStore({ file: record.secrets, protection: async () => 'keychain', isLocked: () => lock.isLocked(), lock });

    assert.equal((await lock.state()).enabled, false);
    assert.equal(await lock.isLocked(), false);
    assert.equal(await secrets.get('authdeck_link_v1'), null);
    assert.equal(await secrets.get('authdeck_keys_a'), null);
    assert.equal(sealCalls, 0, 'read-only access does not seal');
    assert.equal(fs.existsSync(paths(dir).record), false, 'secrets.bin is not created on read');
    assert.equal(fs.existsSync(dir), false, 'deck directory is not created on read');

    await secrets.set('authdeck_link_v1', 'link');
    assert.equal(sealCalls, 1);
    assert.equal(fs.existsSync(paths(dir).record), true);
  });

  it('retire() awaits an in-flight migration before resolving so deletion leaves nothing behind', async () => {
    const dir = path.join(tempHome(), 'deck');
    await legacyDeck(dir);
    let releaseSeal!: () => void;
    let sealStarted!: () => void;
    const sealing = new Promise<void>((resolve) => {
      sealStarted = resolve;
    });
    const sealer = {
      seal: async (text: string) => {
        sealStarted();
        await new Promise<void>((resolve) => {
          releaseSeal = resolve;
        });
        return fakeSealer.seal(text);
      },
      open: (sealed: Uint8Array) => fakeSealer.open(sealed),
    };
    const record = new DeckRecordFile(paths(dir), sealer);
    const readDuringMigration = record.secrets.read().catch(() => 'retired');
    await sealing;

    let retireResolved = false;
    const retiring = record.retire().then(() => {
      retireResolved = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(retireResolved, false, 'retire() waits while migration is still in flight');

    releaseSeal();
    await retiring;
    assert.equal(retireResolved, true);
    await readDuringMigration;

    fs.rmSync(dir, { recursive: true, force: true });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(fs.existsSync(dir), false, 'migration cannot touch disk after retire() resolves');
  });
});

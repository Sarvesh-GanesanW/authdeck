/**
 * Security review of the computer deck (branch computer-deck): app lock's state lives in its own
 * file, deck/lock.bin, next to deck/secrets.bin. deckLock.ts says it is "sealed like the secrets,
 * so editing it can't turn the lock off", and the docs say "Restarting doesn't end the pause".
 *
 * Attack: someone at the unlocked computer (or a program running as you, with no Keychain prompt,
 * since nothing is read) deletes lock.bin, or puts back an older copy, and restarts AuthDeck Agent.
 * A missing file reads as "app lock off, no passcode", so the main process hands out every secret
 * again and accepts a new passcode without the old one; an older copy brings back a fresh set of
 * tries. On a computer without Touch ID the deck's own screens then offer to set a passcode, which
 * the attacker does, and the vault opens.
 *
 * Expected: lock state can't be dropped or rolled back apart from the secrets it guards. These
 * tests fail while it can.
 *
 * Since the fix the lock record lives inside secrets.bin, so the attacks here are the ones left
 * against the lock alone: deleting lock.bin (or planting one that says "app lock off"), and
 * putting an older copy of the lock record back as lock.bin. Rolling back the whole of
 * secrets.bin is a known limit and isn't tested as an attack.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { deckBridgeErrorCode } from '../../src/shared/deckBridge.ts';
import { DeckLock, emptyLockRecord } from '../../src/main/deck/deckLock.ts';
import { DeckRecordFile } from '../../src/main/deck/deckRecord.ts';
import { FREE_PASSCODE_TRIES } from '../../src/main/deck/passcode.ts';
import { DeckSecretStore } from '../../src/main/deck/secretStore.ts';
import { fakeSealer, tempHome } from '../deckHelpers.ts';

const TEST_COST = { N: 16, r: 8, p: 1 };
const OWNER_PASSCODE = 'owner passcode';
const VAULT_KEYS = 'authdeck_keys_AAAAAAAAAAAAAAAAAAAAAA';

/** One start of AuthDeck Agent's deck: the lock and the secret store over the same folder. */
function startDeck(dir: string, clock = { now: 1_000_000 }) {
  const record = new DeckRecordFile({ record: path.join(dir, 'secrets.bin'), legacyLock: path.join(dir, 'lock.bin') }, fakeSealer);
  const lock = new DeckLock({
    file: record.lock,
    touchId: { canPrompt: () => false, prompt: async () => undefined },
    cost: TEST_COST,
    now: () => clock.now,
  });
  const secrets = new DeckSecretStore({
    file: record.secrets,
    protection: async () => 'keychain',
    isLocked: () => lock.isLocked(),
  });
  return { lock, secrets };
}

/** What an attacker can write without the computer's key store in these tests: a sealed lock.bin. */
async function plantLockFile(dir: string, lock: unknown): Promise<void> {
  fs.writeFileSync(path.join(dir, 'lock.bin'), await fakeSealer.seal(JSON.stringify(lock)));
}

/** The lock record as it is inside secrets.bin now. */
async function currentLockRecord(dir: string): Promise<unknown> {
  return JSON.parse(await fakeSealer.open(fs.readFileSync(path.join(dir, 'secrets.bin')))).lock;
}

/** The owner's setup: a passcode, app lock on, and the vault's keys in the store. */
async function ownerSetUp(dir: string): Promise<void> {
  const { lock, secrets } = startDeck(dir);
  assert.deepEqual(await lock.setPasscode({ current: null, next: OWNER_PASSCODE }), { ok: true });
  await secrets.set(VAULT_KEYS, 'the vault keys');
  assert.deepEqual(await lock.setEnabled(true), { ok: true });
}

describe('computer deck review: the lock file', () => {
  it('stays locked after a restart (the documented behaviour)', async () => {
    const dir = path.join(tempHome(), 'deck');
    await ownerSetUp(dir);
    const { secrets } = startDeck(dir);
    await assert.rejects(secrets.get(VAULT_KEYS), (err: unknown) => deckBridgeErrorCode(err) === 'locked');
  });

  it('stays locked when lock.bin is deleted, or one saying "off" is planted, before a restart', async () => {
    const dir = path.join(tempHome(), 'deck');
    await ownerSetUp(dir);

    fs.rmSync(path.join(dir, 'lock.bin'), { force: true });
    await plantLockFile(dir, emptyLockRecord());
    const { lock, secrets } = startDeck(dir);

    const handedOut = await secrets.get(VAULT_KEYS).then(
      () => 'handed out',
      (err: unknown) => deckBridgeErrorCode(err),
    );
    assert.equal(handedOut, 'locked', 'Deleting lock.bin turned app lock off: the vault keys are handed out without the passcode.');
    assert.notDeepEqual(
      await lock.setPasscode({ current: null, next: 'attacker passcode' }).catch((err: unknown) => deckBridgeErrorCode(err)),
      { ok: true },
      'Deleting lock.bin let a new passcode be set without the old one.',
    );
  });

  it('keeps the pause when an older lock record is put back', async () => {
    const dir = path.join(tempHome(), 'deck');
    const clock = { now: 1_000_000 };
    await ownerSetUp(dir);
    const fresh = await currentLockRecord(dir);

    const first = startDeck(dir, clock).lock;
    for (let i = 0; i < FREE_PASSCODE_TRIES; i++) await first.confirm({ reason: 'x', passcode: `guess-${i}-xx` });
    assert.equal((await first.state()).passcodeBlockedUntil, clock.now + 30_000, 'paused after five wrong tries');

    // Put the copy from before the guesses back, and restart.
    await plantLockFile(dir, fresh);
    const restarted = startDeck(dir, clock).lock;
    assert.notEqual((await restarted.state()).passcodeBlockedUntil, null, 'An older lock.bin ended the pause and gave five more tries.');
  });
});

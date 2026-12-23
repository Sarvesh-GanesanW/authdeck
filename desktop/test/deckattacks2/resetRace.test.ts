/**
 * Second security review of the computer deck (branch computer-deck): Reset deck can leave the
 * old sealed record on disk.
 *
 * resetDeck (deckReset.ts) removes `<home>/deck` and then swaps in new storage objects
 * (ComputerDeck.openStorage). A write that the old DeckSecretStore started before the reset is
 * still queued in the old SealedJsonFile (behind another write whose seal is running): the file
 * holds the whole old record (every secret and the old lock record) in memory, and when the
 * queued write runs, SealedJsonFile.update recreates the folder (ensurePrivateDir) and writes
 * secrets.bin after the folder is gone. The new storage then reads that file, so the "forgotten"
 * vault keys, env set keys and old passcode come back.
 *
 * When: any secret write in flight while the reset runs. From the deck page (askToReset) the
 * window isn't closed at all, so the page keeps running and writing until its reload; from the
 * agent window the window is destroyed, but a handler already inside SealedJsonFile.update
 * finishes regardless. The window is short (one async seal), so this is a race, not a lever an
 * outsider can pull: the person believes the deck's keys are gone and they aren't.
 *
 * Expected: after a confirmed reset, the deck's storage starts empty. This test fails while a
 * write from before the reset can land after it.
 *
 * Edited after the fix, where the contract changed (and only there):
 * - resetDeck takes a new step, retireStorage, which retires the old record (later calls refused,
 *   queued writes dropped) and waits for a write already in flight. ComputerDeck passes
 *   DeckRecordFile.retire (with DeckPrivateFiles.retire); here openStorage keeps the record so the
 *   test can pass it too.
 * - Because the reset now waits for the write in flight, the held seal is released once the old
 *   record is retired (inside retireStorage, before its wait), not after the reset resolved;
 *   awaiting the reset first would wait forever on the held seal.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DeckRecordFile } from '../../src/main/deck/deckRecord.ts';
import { resetDeck } from '../../src/main/deck/deckReset.ts';
import type { Sealer } from '../../src/main/deck/sealedFile.ts';
import { DeckSecretStore } from '../../src/main/deck/secretStore.ts';
import { fakeSealer, tempHome } from '../deckHelpers.ts';

const VAULT_KEYS = 'authdeck_keys_AAAAAAAAAAAAAAAAAAAAAA';
const ENV_KEYS = 'authdeck_keys_BBBBBBBBBBBBBBBBBBBBBB';

/** fakeSealer, except that a seal can be held, as safeStorage's async seal takes its time. */
function holdableSealer() {
  let hold: { started: () => void; release: Promise<void> } | null = null;
  const sealer: Sealer = {
    async seal(text) {
      if (hold) {
        const current = hold;
        hold = null;
        current.started();
        await current.release;
      }
      return fakeSealer.seal(text);
    },
    open: (sealed) => fakeSealer.open(sealed),
  };
  /** The next seal waits for `release`; resolves once it started waiting. */
  function holdNext(release: Promise<void>): Promise<void> {
    return new Promise((started) => {
      hold = { started, release };
    });
  }
  return { sealer, holdNext };
}

/** ComputerDeck.openStorage, without Electron: one record, its lock off, its secret store. */
function openStorage(dir: string, sealer: Sealer) {
  const record = new DeckRecordFile({ record: path.join(dir, 'secrets.bin'), legacyLock: path.join(dir, 'lock.bin') }, sealer);
  return { record, store: new DeckSecretStore({ file: record.secrets, protection: async () => 'keychain', isLocked: async () => false }) };
}

describe('computer deck review 2: Reset deck', () => {
  it('forgets the old keys even when a secret write was in flight', async () => {
    const dir = path.join(tempHome(), 'deck');
    const { sealer, holdNext } = holdableSealer();
    let opened = openStorage(dir, sealer);
    const storage = () => opened.store;
    await storage().set(VAULT_KEYS, 'the old vault keys');

    // The deck saves two keys; the first one's seal is still running, and the second waits
    // behind it, when the person confirms Reset.
    let release!: () => void;
    const sealing = holdNext(new Promise<void>((resolve) => (release = resolve)));
    const firstWrite = storage().set(ENV_KEYS, 'an env set key').catch(() => 'failed');
    await sealing;
    const queuedWrite = storage().set(ENV_KEYS, 'the env set key again').catch(() => 'failed');

    const oldRecord = opened.record;
    const resetting = resetDeck({
      confirm: async () => true,
      checkCanUnpair: () => undefined,
      closeWindow: () => undefined,
      retireStorage: () => {
        const retired = oldRecord.retire();
        release();
        return retired;
      },
      deckDir: dir,
      clearBrowserStorage: async () => undefined,
      reopenStorage: () => {
        opened = openStorage(dir, sealer);
      },
      unpairDeck: () => undefined,
    });
    const reset = await resetting;
    assert.equal(reset, true);
    assert.equal(fs.existsSync(path.join(dir, 'secrets.bin')), false, 'the reset removed the record');

    await firstWrite;
    await queuedWrite;

    assert.equal(
      await storage().get(VAULT_KEYS),
      null,
      'A write queued before Reset deck wrote the whole old record back: the "forgotten" vault keys are on disk and handed to the fresh deck.',
    );
  });
});

/**
 * Second security review of the computer deck (branch computer-deck): a relock that comes while a
 * lock call waits its turn doesn't win.
 *
 * DeckLock (deckLock.ts) says "a check that began in an older [generation] never unlocks when it
 * finishes". But the generation is read when the queued job starts, not when the call came in:
 * - checkPasscode reads `this.generation` at the top of its job, so a passcode sent before the
 *   computer locked or slept, still waiting behind another lock call, unlocks after the relock;
 * - setEnabled(true) sets `unlocked = true` with no generation check at all, so turning app lock
 *   on while a relock comes in leaves the main process unlocked after the computer locked.
 *
 * Who gains: nobody at a distance. The deck page hears lockRelocked and locks its own screens, so
 * this only opens the main process's gate (secrets handed to the deck page without an unlock)
 * after the system said lock. It needs two lock calls in flight, or one queued, at the moment the
 * computer locks or sleeps.
 *
 * Expected: a relock after a call came in wins over that call. These tests fail while it doesn't.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DeckLock } from '../../src/main/deck/deckLock.ts';
import { DeckRecordFile } from '../../src/main/deck/deckRecord.ts';
import { fakeSealer, tempHome } from '../deckHelpers.ts';

const TEST_COST = { N: 16, r: 8, p: 1 };
const OWNER_PASSCODE = 'owner passcode';

function newLock(): DeckLock {
  const dir = path.join(tempHome(), 'deck');
  const record = new DeckRecordFile({ record: path.join(dir, 'secrets.bin'), legacyLock: path.join(dir, 'lock.bin') }, fakeSealer);
  return new DeckLock({ file: record.lock, touchId: { canPrompt: () => false, prompt: async () => undefined }, cost: TEST_COST });
}

describe('computer deck review 2: relock while a lock call waits', () => {
  it('stays locked when the computer locks after a passcode was sent but before its check ran', async () => {
    const lock = newLock();
    assert.deepEqual(await lock.setPasscode({ current: null, next: OWNER_PASSCODE }), { ok: true });
    assert.deepEqual(await lock.setEnabled(true), { ok: true });
    lock.relock();
    assert.equal(await lock.isLocked(), true);

    // A wrong try is being checked; the right passcode waits behind it; then the computer sleeps.
    const wrong = lock.confirm({ reason: 'unlock', passcode: 'not the passcode' });
    const right = lock.confirm({ reason: 'unlock', passcode: OWNER_PASSCODE });
    lock.relockFromSystem();
    await wrong;
    await right;

    assert.equal(await lock.isLocked(), true, 'A passcode sent before the computer slept unlocked the deck after it slept.');
  });

  it('stays locked when the computer locks while app lock is being turned on', async () => {
    const lock = newLock();
    assert.deepEqual(await lock.setPasscode({ current: null, next: OWNER_PASSCODE }), { ok: true });

    const turningOn = lock.setEnabled(true);
    lock.relockFromSystem();
    assert.deepEqual(await turningOn, { ok: true });

    assert.equal(await lock.isLocked(), true, 'Turning app lock on overrode a system lock that came in meanwhile: the deck is unlocked.');
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { deckBridgeErrorCode } from '../src/shared/deckBridge.ts';
import { DeckLock, emptyLockRecord, parseLockRecord, type LockRecord, type TouchId } from '../src/main/deck/deckLock.ts';
import { FREE_PASSCODE_TRIES, passcodePauseMs, SCRYPT_COST } from '../src/main/deck/passcode.ts';
import { SealedJsonFile } from '../src/main/deck/sealedFile.ts';
import { fakeSealer, tempHome } from './deckHelpers.ts';

/** Cheap scrypt, so tests run fast; the app uses SCRYPT_COST. */
const TEST_COST = { N: 16, r: 8, p: 1 };
const PASSCODE = 'correct horse';

/** Touch ID never prompts in tests: the stand-in answers as told. */
function fakeTouchId(options: { available?: boolean; passes?: boolean } = {}): TouchId & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    canPrompt: () => options.available ?? false,
    prompt: async (reason) => {
      prompts.push(reason);
      if (!(options.passes ?? true)) throw new Error('cancelled');
    },
  };
}

function makeLock(options: { file?: string; touchId?: TouchId; clock?: { now: number } } = {}) {
  const file = options.file ?? path.join(tempHome(), 'deck', 'lock.bin');
  const clock = options.clock ?? { now: 1_000_000 };
  const lock = new DeckLock({
    file: new SealedJsonFile<LockRecord>(file, fakeSealer, emptyLockRecord, parseLockRecord),
    touchId: options.touchId ?? fakeTouchId(),
    cost: TEST_COST,
    now: () => clock.now,
  });
  return { lock, file, clock };
}

async function rejectsWith(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => deckBridgeErrorCode(err) === code);
}

describe('deck passcode pause', () => {
  it('allows five tries, then pauses 30 seconds, doubling up to an hour', () => {
    for (let failures = 0; failures < FREE_PASSCODE_TRIES; failures++) assert.equal(passcodePauseMs(failures), 0);
    assert.equal(passcodePauseMs(5), 30_000);
    assert.equal(passcodePauseMs(6), 60_000);
    assert.equal(passcodePauseMs(7), 120_000);
    assert.equal(passcodePauseMs(12), 3_600_000);
    assert.equal(passcodePauseMs(1000), 3_600_000);
  });

  it('uses scrypt N=2^17, r=8, p=1 in the app', () => {
    assert.deepEqual(SCRYPT_COST, { N: 131072, r: 8, p: 1 });
  });
});

describe('deck app lock', () => {
  it('starts off and unlocked, with nothing to unlock with', async () => {
    const { lock } = makeLock();
    assert.deepEqual(await lock.state(), { touchId: false, passcodeSet: false, enabled: false, unlocked: true, passcodeBlockedUntil: null });
    assert.equal(await lock.isLocked(), false);
    assert.deepEqual(await lock.setEnabled(true), { ok: false, failure: 'unavailable' });
    assert.deepEqual(await lock.confirm({ reason: 'x' }), { ok: false, failure: 'unavailable' });
  });

  it('locks after a restart and unlocks with the passcode, keeping only a hash', async () => {
    const { lock, file } = makeLock();
    assert.deepEqual(await lock.setPasscode({ current: null, next: PASSCODE }), { ok: true });
    assert.deepEqual(await lock.setEnabled(true), { ok: true });
    assert.equal(await lock.isLocked(), false, 'turning it on starts unlocked');
    const sealed = fs.readFileSync(file);
    assert.ok(!(await fakeSealer.open(sealed)).includes(PASSCODE), 'no passcode in the lock file');

    const restarted = makeLock({ file }).lock;
    assert.equal(await restarted.isLocked(), true);
    assert.deepEqual(await restarted.confirm({ reason: 'see codes', passcode: 'wrong passcode' }), { ok: false, failure: 'wrong-passcode' });
    assert.equal(await restarted.isLocked(), true);
    assert.deepEqual(await restarted.confirm({ reason: 'see codes', passcode: PASSCODE }), { ok: true });
    assert.equal(await restarted.isLocked(), false);
    restarted.relock();
    assert.equal(await restarted.isLocked(), true);
  });

  it('pauses after five wrong passcodes, and the pause survives a restart', async () => {
    const { lock, file, clock } = makeLock();
    await lock.setPasscode({ current: null, next: PASSCODE });
    await lock.setEnabled(true);
    lock.relock();
    for (let i = 1; i < FREE_PASSCODE_TRIES; i++) assert.deepEqual(await lock.confirm({ reason: 'x', passcode: `wrong-${i}-xx` }), { ok: false, failure: 'wrong-passcode' });
    assert.deepEqual(await lock.confirm({ reason: 'x', passcode: 'wrong-5-xx' }), { ok: false, failure: 'wrong-passcode', blockedUntil: clock.now + 30_000 });

    const restarted = makeLock({ file, clock }).lock;
    assert.deepEqual(await restarted.confirm({ reason: 'x', passcode: PASSCODE }), { ok: false, failure: 'blocked', blockedUntil: clock.now + 30_000 }, 'even the right one waits');
    assert.equal((await restarted.state()).passcodeBlockedUntil, clock.now + 30_000);
    clock.now += 30_000;
    assert.deepEqual(await restarted.confirm({ reason: 'x', passcode: 'wrong-6-xx' }), { ok: false, failure: 'wrong-passcode', blockedUntil: clock.now + 60_000 });
    clock.now += 60_000;
    assert.deepEqual(await restarted.confirm({ reason: 'x', passcode: PASSCODE }), { ok: true });
    assert.equal((await restarted.state()).passcodeBlockedUntil, null);
    lock.relock();
    assert.deepEqual(await makeLock({ file, clock }).lock.confirm({ reason: 'x', passcode: 'wrong-again' }), { ok: false, failure: 'wrong-passcode' }, 'a success resets the count');
  });

  it('checks parallel guesses one at a time, so they cannot skip the pause', async () => {
    const { lock } = makeLock();
    await lock.setPasscode({ current: null, next: PASSCODE });
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => lock.confirm({ reason: 'x', passcode: `guess-${i}-xx` })));
    assert.equal(results.filter((result) => !result.ok && result.failure === 'blocked').length, 3);
  });

  it('does not count a passcode that could never have been set', async () => {
    const { lock } = makeLock();
    await lock.setPasscode({ current: null, next: PASSCODE });
    for (let i = 0; i < 10; i++) assert.deepEqual(await lock.confirm({ reason: 'x', passcode: '123' }), { ok: false, failure: 'wrong-passcode' });
    assert.deepEqual(await lock.confirm({ reason: 'x', passcode: PASSCODE }), { ok: true });
    await rejectsWith(lock.confirm({ reason: 'x', passcode: 42 }), 'bad-name');
  });

  it('changes the passcode only with the current one', async () => {
    const { lock } = makeLock();
    await lock.setPasscode({ current: null, next: PASSCODE });
    assert.deepEqual(await lock.setPasscode({ current: null, next: 'another one' }), { ok: false, failure: 'wrong-passcode' });
    assert.deepEqual(await lock.setPasscode({ current: 'not the one', next: 'another one' }), { ok: false, failure: 'wrong-passcode' });
    assert.deepEqual(await lock.setPasscode({ current: PASSCODE, next: 'another one' }), { ok: true });
    assert.deepEqual(await lock.confirm({ reason: 'x', passcode: 'another one' }), { ok: true });
    await rejectsWith(lock.setPasscode({ current: null, next: 'short' }), 'bad-name');
  });

  it('unlocks with Touch ID when no passcode is typed, and passes the reason', async () => {
    const touchId = fakeTouchId({ available: true });
    const { lock } = makeLock({ touchId });
    assert.deepEqual(await lock.setEnabled(true), { ok: true });
    lock.relock();
    assert.deepEqual(await lock.confirm({ reason: 'show your 2FA codes' }), { ok: true });
    assert.deepEqual(touchId.prompts, ['show your 2FA codes']);
    assert.equal(await lock.isLocked(), false);
  });

  it('reports a cancelled Touch ID and stays locked', async () => {
    const { lock } = makeLock({ touchId: fakeTouchId({ available: true, passes: false }) });
    await lock.setEnabled(true);
    lock.relock();
    assert.deepEqual(await lock.confirm({ reason: 'x' }), { ok: false, failure: 'cancelled' });
    assert.equal(await lock.isLocked(), true);
  });

  it('needs an unlock to turn app lock off or to set a first passcode', async () => {
    const { lock } = makeLock({ touchId: fakeTouchId({ available: true }) });
    await lock.setEnabled(true);
    lock.relockFromSystem();
    await rejectsWith(lock.setEnabled(false), 'locked');
    await rejectsWith(lock.setPasscode({ current: null, next: PASSCODE }), 'locked');
    await lock.confirm({ reason: 'x' });
    assert.deepEqual(await lock.setEnabled(false), { ok: true });
    assert.equal(await lock.isLocked(), false);
  });

  it('asks Touch ID before a first passcode where Touch ID guards the deck', async () => {
    const touchId = fakeTouchId({ available: true });
    const { lock } = makeLock({ touchId });
    assert.deepEqual(await lock.setPasscode({ current: null, next: PASSCODE }), { ok: true });
    assert.deepEqual(touchId.prompts, ['set a passcode for AuthDeck']);
    assert.equal((await lock.state()).passcodeSet, true);
  });

  it('sets no first passcode when that Touch ID check is cancelled', async () => {
    const { lock } = makeLock({ touchId: fakeTouchId({ available: true, passes: false }) });
    assert.deepEqual(await lock.setPasscode({ current: null, next: PASSCODE }), { ok: false, failure: 'cancelled' });
    assert.equal((await lock.state()).passcodeSet, false);
  });

  it('asks no Touch ID for a first passcode where there is none, nor to change a passcode', async () => {
    const without = fakeTouchId({ available: false });
    await makeLock({ touchId: without }).lock.setPasscode({ current: null, next: PASSCODE });
    assert.deepEqual(without.prompts, []);

    const touchId = fakeTouchId({ available: true });
    const { lock } = makeLock({ touchId });
    await lock.setPasscode({ current: null, next: PASSCODE });
    assert.deepEqual(await lock.setPasscode({ current: PASSCODE, next: 'another one' }), { ok: true });
    assert.equal(touchId.prompts.length, 1, 'only the first passcode asked');
  });
});

describe('deck app lock: a relock during a check', () => {
  it('stays locked when Touch ID passes after the computer locked', async () => {
    let pass: () => void = () => undefined;
    let prompted: () => void = () => undefined;
    const promptStarted = new Promise<void>((resolve) => (prompted = resolve));
    const touchId: TouchId = {
      canPrompt: () => true,
      prompt: () =>
        new Promise<void>((resolve) => {
          pass = resolve;
          prompted();
        }),
    };
    const { lock } = makeLock({ touchId });
    await lock.setEnabled(true);
    lock.relock();
    const confirming = lock.confirm({ reason: 'x' });
    await promptStarted;
    lock.relockFromSystem();
    pass();
    assert.deepEqual(await confirming, { ok: false, failure: 'cancelled' });
    assert.equal(await lock.isLocked(), true);
  });

  it('stays locked when the right passcode finishes checking after a relock, and a new check unlocks', async () => {
    const file = path.join(tempHome(), 'deck', 'lock.bin');
    const sealed = new SealedJsonFile<LockRecord>(file, fakeSealer, emptyLockRecord, parseLockRecord);
    let onWrite: () => void = () => undefined;
    // Relocks while the check runs: right after it counted the try, before scrypt answers.
    const document = {
      read: () => sealed.read(),
      update: <R>(change: (record: LockRecord) => R) => sealed.update(change).finally(() => onWrite()),
    };
    const lock = new DeckLock({ file: document, touchId: fakeTouchId(), cost: TEST_COST, now: () => 1_000_000 });
    await lock.setPasscode({ current: null, next: PASSCODE });
    await lock.setEnabled(true);
    lock.relock();

    onWrite = () => {
      onWrite = () => undefined;
      lock.relock();
    };
    assert.deepEqual(await lock.confirm({ reason: 'x', passcode: PASSCODE }), { ok: false, failure: 'cancelled' });
    assert.equal(await lock.isLocked(), true);

    assert.deepEqual(await lock.confirm({ reason: 'x', passcode: PASSCODE }), { ok: true });
    assert.equal(await lock.isLocked(), false);
  });
});

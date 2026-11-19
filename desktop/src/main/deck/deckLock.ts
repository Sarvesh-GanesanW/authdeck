import { MAX_DECK_PASSCODE_LENGTH, MIN_DECK_PASSCODE_LENGTH, type DeckLockResult, type DeckLockState } from '../../shared/deckBridge.ts';
import { DeckError, storageFailed } from './errors.ts';
import { hashPasscode, passcodeMatches, passcodePauseMs, type PasscodeHash, type ScryptCost } from './passcode.ts';
import type { SealedJsonFile } from './sealedFile.ts';

/** What the lock file keeps (sealed like the secrets, so editing it can't turn the lock off). */
export interface LockRecord {
  enabled: boolean;
  passcode: PasscodeHash | null;
  /** Wrong passcodes in a row; kept so a restart doesn't reset the pause. */
  failures: number;
  blockedUntil: number | null;
}

export function emptyLockRecord(): LockRecord {
  return { enabled: false, passcode: null, failures: 0, blockedUntil: null };
}

export function parseLockRecord(value: unknown): LockRecord {
  const record = value as Partial<LockRecord> | null;
  const passcode = record?.passcode;
  const passcodeOk = passcode === null || (typeof passcode === 'object' && typeof passcode?.salt === 'string' && typeof passcode.hash === 'string' && Number.isInteger(passcode.N));
  if (typeof record?.enabled !== 'boolean' || !passcodeOk || !Number.isInteger(record.failures) || !(record.blockedUntil === null || typeof record.blockedUntil === 'number')) {
    throw new Error('The deck lock file is not one this version of AuthDeck Agent wrote');
  }
  return record as LockRecord;
}

/** Touch ID, or a stand-in in tests. */
export interface TouchId {
  canPrompt(): boolean;
  /** Resolves when the person passed; rejects when they cancelled or it failed. */
  prompt(reason: string): Promise<void>;
}

export interface DeckLockDeps {
  file: SealedJsonFile<LockRecord>;
  touchId: TouchId;
  cost: ScryptCost;
  now?: () => number;
}

const DEFAULT_REASON = 'unlock AuthDeck';
const MAX_REASON_LENGTH = 200;

/**
 * App lock, enforced here rather than in the deck's screens: while it is on and no unlock passed,
 * isLocked() is true and the secret store withholds LOCKED secrets. The unlock lives in memory
 * only, so a restart, relock() or the computer locking or sleeping (relockFromSystem) ends it.
 * Checks run one at a time, so parallel guesses can't slip past the pause.
 */
export class DeckLock {
  private unlocked = false;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  private readonly deps: DeckLockDeps;

  constructor(deps: DeckLockDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  async isLocked(): Promise<boolean> {
    return (await this.record()).enabled && !this.unlocked;
  }

  async state(): Promise<DeckLockState> {
    const record = await this.record();
    const blocked = record.blockedUntil !== null && record.blockedUntil > this.now() ? record.blockedUntil : null;
    return {
      touchId: this.deps.touchId.canPrompt(),
      passcodeSet: record.passcode !== null,
      enabled: record.enabled,
      // With app lock off nothing is withheld, which is what "unlocked" tells the deck.
      unlocked: !record.enabled || this.unlocked,
      passcodeBlockedUntil: blocked,
    };
  }

  confirm(input: unknown): Promise<DeckLockResult> {
    return this.serialized(async () => {
      const { reason, passcode } = readConfirmInput(input);
      if (passcode !== undefined) return this.checkPasscode(passcode);
      if (!this.deps.touchId.canPrompt()) return { ok: false, failure: 'unavailable' };
      try {
        await this.deps.touchId.prompt(reason);
      } catch {
        return { ok: false, failure: 'cancelled' };
      }
      this.unlocked = true;
      return { ok: true };
    });
  }

  setPasscode(input: unknown): Promise<DeckLockResult> {
    return this.serialized(async () => {
      const { current, next } = readSetPasscodeInput(input);
      const record = await this.record();
      if (record.passcode !== null) {
        if (current === null) return { ok: false, failure: 'wrong-passcode' };
        const checked = await this.checkPasscode(current);
        if (!checked.ok) return checked;
      } else if (record.enabled && !this.unlocked) {
        throw new DeckError('locked', 'Unlock the deck before you set a passcode.');
      }
      const passcode = await hashPasscode(next, this.deps.cost);
      await this.write((latest) => {
        latest.passcode = passcode;
        latest.failures = 0;
        latest.blockedUntil = null;
      });
      return { ok: true };
    });
  }

  setEnabled(enabled: unknown): Promise<DeckLockResult> {
    return this.serialized(async () => {
      if (typeof enabled !== 'boolean') throw new DeckError('bad-name', 'App lock is either on or off.');
      const record = await this.record();
      if (record.enabled === enabled) return { ok: true };
      if (!enabled) {
        if (!this.unlocked) throw new DeckError('locked', 'Unlock the deck before you turn app lock off.');
      } else {
        if (record.passcode === null && !this.deps.touchId.canPrompt()) return { ok: false, failure: 'unavailable' };
        // Everything was readable a moment ago; turning the lock on starts it unlocked.
        this.unlocked = true;
      }
      await this.write((latest) => {
        latest.enabled = enabled;
      });
      return { ok: true };
    });
  }

  /** The deck asked (Lock now, or the vault's auto-lock). */
  relock(): void {
    this.unlocked = false;
  }

  /** The computer locked or went to sleep. */
  relockFromSystem(): void {
    this.unlocked = false;
  }

  /** Counts the try before checking it, so killing the app mid-check never saves a guess. */
  private async checkPasscode(passcode: string): Promise<DeckLockResult> {
    const record = await this.record();
    if (record.passcode === null) return { ok: false, failure: 'unavailable' };
    const now = this.now();
    if (record.blockedUntil !== null && record.blockedUntil > now) return { ok: false, failure: 'blocked', blockedUntil: record.blockedUntil };
    // Could never have been set, so it can't be right; not worth a try or a pause.
    if (!isPasscodeShaped(passcode)) return { ok: false, failure: 'wrong-passcode' };
    const blockedUntil = await this.write((latest) => {
      latest.failures += 1;
      const pause = passcodePauseMs(latest.failures);
      latest.blockedUntil = pause > 0 ? now + pause : null;
      return latest.blockedUntil;
    });
    if (!(await passcodeMatches(passcode, record.passcode))) {
      return blockedUntil === null ? { ok: false, failure: 'wrong-passcode' } : { ok: false, failure: 'wrong-passcode', blockedUntil };
    }
    await this.write((latest) => {
      latest.failures = 0;
      latest.blockedUntil = null;
    });
    this.unlocked = true;
    return { ok: true };
  }

  private async record(): Promise<LockRecord> {
    try {
      return await this.deps.file.read();
    } catch (err) {
      throw storageFailed('read the deck\'s lock settings', err);
    }
  }

  private async write<R>(change: (record: LockRecord) => R): Promise<R> {
    try {
      return await this.deps.file.update(change);
    } catch (err) {
      throw storageFailed('save the deck\'s lock settings', err);
    }
  }

  private serialized<R>(job: () => Promise<R>): Promise<R> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

function readConfirmInput(input: unknown): { reason: string; passcode?: string } {
  const { reason, passcode } = (typeof input === 'object' && input !== null ? input : {}) as { reason?: unknown; passcode?: unknown };
  if (passcode !== undefined && typeof passcode !== 'string') throw new DeckError('bad-name', 'A passcode is text.');
  const text = typeof reason === 'string' && reason.trim() !== '' ? reason.trim().slice(0, MAX_REASON_LENGTH) : DEFAULT_REASON;
  return passcode === undefined ? { reason: text } : { reason: text, passcode };
}

function readSetPasscodeInput(input: unknown): { current: string | null; next: string } {
  const { current, next } = (typeof input === 'object' && input !== null ? input : {}) as { current?: unknown; next?: unknown };
  if (!isPasscodeShaped(next)) throw new DeckError('bad-name', `A passcode needs ${MIN_DECK_PASSCODE_LENGTH} to ${MAX_DECK_PASSCODE_LENGTH} characters.`);
  if (current !== null && current !== undefined && typeof current !== 'string') throw new DeckError('bad-name', 'A passcode is text.');
  return { current: current ?? null, next };
}

function isPasscodeShaped(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const length = [...value].length;
  return length >= MIN_DECK_PASSCODE_LENGTH && length <= MAX_DECK_PASSCODE_LENGTH;
}

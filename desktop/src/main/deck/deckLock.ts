import { MAX_DECK_PASSCODE_LENGTH, MIN_DECK_PASSCODE_LENGTH, type DeckLockResult, type DeckLockState } from '../../shared/deckBridge.ts';
import { DeckError, storageFailed } from './errors.ts';
import { hashPasscode, passcodeMatches, passcodePauseMs, type PasscodeHash, type ScryptCost } from './passcode.ts';
import type { JsonDocument } from './deckRecord.ts';

/**
 * App lock's state. It lives inside the deck's sealed secrets record (DeckRecordFile), so it can't
 * be edited, deleted or put back apart from the secrets it guards. Putting back an older copy of
 * the whole record (secrets and lock together) does bring back its lock state: a known limit.
 */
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
  const failuresOk = Number.isInteger(record?.failures) && record!.failures! >= 0;
  const blockedOk = record?.blockedUntil === null || Number.isFinite(record?.blockedUntil);
  if (typeof record?.enabled !== 'boolean' || !passcodeOk || !failuresOk || !blockedOk) {
    throw new Error('The deck lock record is not one this version of AuthDeck Agent wrote');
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
  /** The lock part of the deck's sealed record (DeckRecordFile.lock). */
  file: JsonDocument<LockRecord>;
  touchId: TouchId;
  cost: ScryptCost;
  now?: () => number;
}

const DEFAULT_REASON = 'unlock AuthDeck';
const FIRST_PASSCODE_REASON = 'set a passcode for AuthDeck';
const MAX_REASON_LENGTH = 200;

/** Internal abort signal so a relock inside file.update cancels a passcode write without writing. */
class RelockedAbortError extends Error {
  override name = 'RelockedAbortError';
}

/**
 * App lock, enforced here rather than in the deck's screens: while it is on and no unlock passed,
 * isLocked() is true and the secret store withholds LOCKED secrets. The unlock lives in memory
 * only, so a restart, relock() or the computer locking or sleeping (relockFromSystem) ends it.
 * Checks run one at a time, so parallel guesses can't slip past the pause. Each relock starts a
 * new generation, and a call that came in during an older one never unlocks when it finishes,
 * even if it waited its turn behind another call while the relock came.
 */
export class DeckLock {
  private unlocked = false;
  /** Bumped by every relock; an unlock counts only in the generation its call came in. */
  private generation = 0;
  /** Last known persisted app-lock state, plus whether setEnabled(true) is currently committing. */
  private lockEnabled = false;
  private enabling = false;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  private readonly deps: DeckLockDeps;

  constructor(deps: DeckLockDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** Current relock generation, incremented on every relock() or relockFromSystem(). */
  get lockGeneration(): number {
    return this.generation;
  }

  /**
   * Synchronous check for an already-loaded lock: true when app lock is enabled (or turning on)
   * and either currently locked or relocked since `generation`.
   */
  isLockedSince(generation: number): boolean {
    return (this.lockEnabled || this.enabling) && (!this.unlocked || this.generation !== generation);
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
    const generation = this.generation;
    return this.serialized(async () => {
      const { reason, passcode } = readConfirmInput(input);
      if (passcode !== undefined) return this.checkPasscode(passcode, generation);
      if (!this.deps.touchId.canPrompt()) return { ok: false, failure: 'unavailable' };
      try {
        await this.deps.touchId.prompt(reason);
      } catch {
        return { ok: false, failure: 'cancelled' };
      }
      return this.unlockIn(generation);
    });
  }

  setPasscode(input: unknown): Promise<DeckLockResult> {
    const generation = this.generation;
    return this.serialized(async () => {
      const { current, next } = readSetPasscodeInput(input);
      const record = await this.record();
      if (record.passcode !== null) {
        if (current === null) return { ok: false, failure: 'wrong-passcode' };
        const checked = await this.checkPasscode(current, generation);
        if (!checked.ok) return checked;
      } else {
        if (record.enabled && !this.unlocked) throw new DeckError('locked', 'Unlock the deck before you set a passcode.');
        if (generation !== this.generation) return { ok: false, failure: 'cancelled' };
        // Where Touch ID guards the deck, a first passcode would become a second way in: the owner confirms it.
        if (this.deps.touchId.canPrompt()) {
          try {
            await this.deps.touchId.prompt(FIRST_PASSCODE_REASON);
          } catch {
            return { ok: false, failure: 'cancelled' };
          }
          if (generation !== this.generation) return { ok: false, failure: 'cancelled' };
        }
      }
      const passcode = await hashPasscode(next, this.deps.cost);
      if (generation !== this.generation) return { ok: false, failure: 'cancelled' };
      const ensureSameGeneration = () => {
        if (generation !== this.generation) throw new RelockedAbortError();
      };
      try {
        await this.write((latest) => {
          ensureSameGeneration();
          latest.passcode = passcode;
          latest.failures = 0;
          latest.blockedUntil = null;
        }, ensureSameGeneration);
      } catch (err) {
        if (err instanceof RelockedAbortError) return { ok: false, failure: 'cancelled' };
        throw err;
      }
      return { ok: true };
    });
  }

  setEnabled(enabled: unknown): Promise<DeckLockResult> {
    const generation = this.generation;
    const unlockedAtCall = this.unlocked;
    return this.serialized(async () => {
      if (typeof enabled !== 'boolean') throw new DeckError('bad-name', 'App lock is either on or off.');
      const record = await this.record();
      if (record.enabled === enabled) return { ok: true };
      const ensureCanDisable = () => {
        if (!unlockedAtCall || generation !== this.generation || !this.unlocked) {
          throw new DeckError('locked', 'Unlock the deck before you turn app lock off.');
        }
      };
      if (!enabled) {
        ensureCanDisable();
      } else {
        if (record.passcode === null && !this.deps.touchId.canPrompt()) return { ok: false, failure: 'unavailable' };
        // Everything was readable a moment ago; turning the lock on starts it unlocked, unless a
        // relock came after the call did, which wins.
        if (generation === this.generation) this.unlocked = true;
      }
      if (enabled) this.enabling = true;
      try {
        await this.write(
          (latest) => {
            if (!enabled) ensureCanDisable();
            latest.enabled = enabled;
          },
          !enabled ? ensureCanDisable : undefined,
        );
      } finally {
        if (enabled) this.enabling = false;
      }
      return { ok: true };
    });
  }

  /** The deck asked (Lock now, or the vault's auto-lock). */
  relock(): void {
    this.lockNow();
  }

  /** The computer locked or went to sleep. */
  relockFromSystem(): void {
    this.lockNow();
  }

  private lockNow(): void {
    this.unlocked = false;
    this.generation += 1;
  }

  /** A check passed: unlocks unless a relock came while it ran, which wins. */
  private unlockIn(generation: number): DeckLockResult {
    if (generation !== this.generation) return { ok: false, failure: 'cancelled' };
    this.unlocked = true;
    return { ok: true };
  }

  /**
   * Counts the try before checking it, so killing the app mid-check never saves a guess.
   * `generation` is the one the public call came in, read before it was queued.
   */
  private async checkPasscode(passcode: string, generation: number): Promise<DeckLockResult> {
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
    return this.unlockIn(generation);
  }

  private async record(): Promise<LockRecord> {
    try {
      const record = await this.deps.file.read();
      this.lockEnabled = record.enabled;
      return record;
    } catch (err) {
      throw storageFailed('read the deck\'s lock settings', err);
    }
  }

  private async write<R>(change: (record: LockRecord) => R, beforeCommit?: () => void): Promise<R> {
    try {
      let enabled = this.lockEnabled;
      const result = await this.deps.file.update((record) => {
        const out = change(record);
        enabled = record.enabled;
        return out;
      }, beforeCommit);
      this.lockEnabled = enabled;
      return result;
    } catch (err) {
      if (err instanceof RelockedAbortError) throw err;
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

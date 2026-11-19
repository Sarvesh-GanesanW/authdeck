/**
 * The computer deck's auto-lock (docs/computer-deck.md, "App lock"): lock after 5 minutes without
 * use, after 1 minute while the window is hidden or minimized, and at once when the main process
 * relocks (the computer locked or slept). Locking the vault also ends the main process's unlock
 * (engine lock() -> forgetUnlock). Phones keep their own rule (the vault's "Lock after" and the
 * engine's background check). Pure apart from the timer it is given, so the rule is tested alone.
 */

export const IDLE_LOCK_MS = 5 * 60_000;
export const HIDDEN_LOCK_MS = 60_000;

export interface AutoLockTimer {
  now(): number;
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface DeckAutoLock {
  /** The person used the deck (a click, a key, a scroll). */
  activity(): void;
  /** The window was hidden or minimized (true), or shown again (false). */
  hidden(isHidden: boolean): void;
  /** The main process relocked: lock now. */
  relocked(): void;
  dispose(): void;
}

/** When the deck locks, given the last use and when the window was hidden (null while shown). */
export function lockDeadline(lastUse: number, hiddenAt: number | null): number {
  const idle = lastUse + IDLE_LOCK_MS;
  return hiddenAt === null ? idle : Math.min(idle, hiddenAt + HIDDEN_LOCK_MS);
}

export function createDeckAutoLock(timer: AutoLockTimer, lock: () => void): DeckAutoLock {
  let lastUse = timer.now();
  let hiddenAt: number | null = null;
  let handle: unknown = null;
  /** Locked for the current spell without use: the next use arms the timer again. */
  let lockedThisSpell = false;

  const lockNow = () => {
    lockedThisSpell = true;
    lock();
  };

  const arm = () => {
    if (handle !== null) timer.clear(handle);
    handle = null;
    if (lockedThisSpell) return;
    const wait = lockDeadline(lastUse, hiddenAt) - timer.now();
    if (wait <= 0) {
      lockNow();
      return;
    }
    handle = timer.set(arm, wait);
  };

  arm();
  return {
    activity() {
      lastUse = timer.now();
      lockedThisSpell = false;
      arm();
    },
    hidden(isHidden) {
      if (isHidden === (hiddenAt !== null)) return;
      hiddenAt = isHidden ? timer.now() : null;
      arm();
    },
    relocked() {
      lockNow();
      arm();
    },
    dispose() {
      if (handle !== null) timer.clear(handle);
      handle = null;
    },
  };
}

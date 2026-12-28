/**
 * One clock for every 2FA key on screen. It ticks on the second boundary, and it runs only while
 * something on screen subscribes to it: a deck with no visible 2FA keys (or a locked vault) has no
 * timer at all. A key asks it which code it is time for and whether that code runs out, so it draws
 * itself anew twice in a code's life. What moves every second moves on the UI thread (countdown.tsx).
 */
import { useCallback, useSyncExternalStore } from 'react';

import { useVaultPart, vaultActions } from '../../auth/useVault';

/** The ring and the code turn copper this many seconds before the code changes. */
export const WARN_SECONDS = 5;

const listeners = new Set<() => void>();
let second = currentSecond();
let timer: ReturnType<typeof setTimeout> | null = null;

function currentSecond(): number {
  return Math.floor(Date.now() / 1000);
}

function scheduleTick(): void {
  // A few ms past the boundary, so the new second has surely begun when the tick reads it.
  timer = setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
}

function tick(): void {
  second = currentSecond();
  listeners.forEach((notify) => notify());
  if (listeners.size > 0) scheduleTick();
  else timer = null;
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  if (!timer) {
    // The clock may have been idle: catch up before the first scheduled tick.
    second = currentSecond();
    scheduleTick();
  }
  return () => {
    listeners.delete(notify);
    if (listeners.size === 0 && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

const noSubscription = () => () => {};

/** What `read` makes of the current second, re-rendering when that changes, while `running`. */
function useClock(running: boolean, read: (second: number) => number): number {
  const subscribeIfRunning = useCallback((notify: () => void) => (running ? subscribe(notify) : noSubscription()), [running]);
  const get = () => read(second);
  const ticked = useSyncExternalStore(subscribeIfRunning, get, get);
  // Stopped, the shared value may be stale from the last time the clock ran.
  return running ? ticked : read(currentSecond());
}

const itself = (s: number) => s;

/** The current second (Unix time), re-rendering on each new second while `running`. */
export function useSecond(running: boolean): number {
  return useClock(running, itself);
}

export interface KeyTime {
  /** Seconds per code; 0 for a HOTP code, which stays until it is used, and while the vault is shut. */
  period: number;
  /** When the code to show began, in ms. */
  from: number;
  /** The code changes within WARN_SECONDS. */
  runsOut: boolean;
}

/**
 * Which code of an account it is time for. `ticking` is false for keys nobody can see (pages waiting
 * off screen); they keep the code they last showed until they come into view.
 */
export function useKeyTime(accountId: string, ticking: boolean): KeyTime {
  const period = useVaultPart((v) => (v.status === 'open' ? (v.accounts.find((a) => a.id === accountId)?.period ?? 0) : 0));
  // Which code it is and whether it runs out, in one number that changes twice in a code's life.
  const at = useClock(ticking && period > 0, (s) => (period > 0 ? 2 * Math.floor(s / period) + (period - (s % period) <= WARN_SECONDS ? 1 : 0) : 0));
  return { period, from: Math.floor(at / 2) * period * 1000, runsOut: at % 2 === 1 };
}

/** An account's code for a key face, or null while the vault is shut. It also changes when the vault does: a HOTP code after its use. */
export function useKeyCode(accountId: string, { period, from }: KeyTime): string | null {
  return useVaultPart((v) => (v.status === 'open' ? (vaultActions.code(accountId, period > 0 ? from : undefined)?.code ?? null) : null));
}

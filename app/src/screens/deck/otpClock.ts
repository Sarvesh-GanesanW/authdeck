/**
 * Which code a 2FA key shows, and whether it runs out. A key follows the clock only while it is on screen,
 * and draws itself anew twice in a code's life. What moves every second moves on the UI thread (countdown.tsx).
 */
import { useVaultPart, vaultActions } from '../../auth/useVault';
import { useClock } from '../../lib/clock';

/** The ring and the code turn copper this many seconds before the code changes. */
export const WARN_SECONDS = 5;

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

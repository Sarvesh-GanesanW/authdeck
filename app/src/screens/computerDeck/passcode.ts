/**
 * What the deck's passcode sheet is asked to do, as a store any screen can call: enter the
 * passcode for an unlock (registered with setDeckPasscodePrompt), or set or change it (Settings,
 * and before the first 2FA or env set setup on a computer without Touch ID). Each call resolves
 * when the sheet closes: true when it passed or was saved, false when cancelled.
 */
import { create } from 'zustand';

import { MAX_DECK_PASSCODE_LENGTH, MIN_DECK_PASSCODE_LENGTH } from '../../platform/deckBridge';

export type PasscodeRequest =
  | { mode: 'enter'; reason: string; check: (passcode: string) => Promise<string | null>; resolve: (passed: boolean) => void }
  | { mode: 'set' | 'change'; resolve: (saved: boolean) => void };

interface PasscodeState {
  request: PasscodeRequest | null;
}

export const usePasscodeSheet = create<PasscodeState>()(() => ({ request: null }));

/** Opens the sheet; an earlier request still open is cancelled first, so no caller waits forever. */
function ask(request: PasscodeRequest): void {
  usePasscodeSheet.getState().request?.resolve(false);
  usePasscodeSheet.setState({ request });
}

export const deckPasscode = {
  enter(reason: string, check: (passcode: string) => Promise<string | null>): Promise<boolean> {
    return new Promise((resolve) => ask({ mode: 'enter', reason, check, resolve }));
  },
  /** Sets a passcode, or changes it when `hasOne`. */
  setUp(hasOne: boolean): Promise<boolean> {
    return new Promise((resolve) => ask({ mode: hasOne ? 'change' : 'set', resolve }));
  },
  /** The sheet closed: settles the request it showed. */
  finish(request: PasscodeRequest, done: boolean): void {
    request.resolve(done);
    if (usePasscodeSheet.getState().request === request) usePasscodeSheet.setState({ request: null });
  },
};

/** Why a new passcode can't be used, or null. Pure. */
export function newPasscodeProblem(next: string, again: string): string | null {
  if (next.length < MIN_DECK_PASSCODE_LENGTH) return `Use at least ${MIN_DECK_PASSCODE_LENGTH} characters.`;
  if (next.length > MAX_DECK_PASSCODE_LENGTH) return `Use at most ${MAX_DECK_PASSCODE_LENGTH} characters.`;
  if (next !== again) return "The two passcodes don't match. Type the new one again.";
  return null;
}

/**
 * Before the first 2FA or env set setup in the computer deck (making, restoring or joining a
 * vault; creating or joining a set): refuse where this computer has no keyring, show the notice
 * about keys on this computer once, and have a passcode set where there is no Touch ID, so app
 * lock can work. A phone goes straight through.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { create } from 'zustand';

import { DECK_LOCKED, DECK_NO_KEYRING, DECK_RESETTING } from '../../platform/computerDeck';
import { type DeckBridge, type DeckLockState, DECK_STORAGE_DAMAGED_MESSAGE, deckBridgeErrorCode } from '../../platform/deckBridge';
import { noteDeckStorageFailure } from '../../platform/deckStorageDamaged';
import { deckBridge, device } from '../../platform/device';
import type { SecretProtection } from '../../platform/adapters';
import { deckPasscode } from './passcode';

const NOTICE_SEEN_KEY = 'authdeck-deck-keys-notice-v1';
const LOCK_STATE_FAILED = "AuthDeck couldn't check app lock on this computer. Close the deck and open it again from AuthDeck Agent, then try again.";

function bridgeDetail(err: unknown): string {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const match = /\[deck:[a-z-]+\]\s*(.+)/s.exec(message);
  return match?.[1]?.trim() ?? '';
}

/**
 * Turns a direct `bridge.lock.*` rejection into a plain user message, noting damaged storage so
 * the reset screen opens. Electron wraps IPC rejections as
 * `"Error invoking remote method '...': Error: [deck:<code>] ..."`, which must never be shown.
 */
export function deckLockErrorMessage(err: unknown, fallback: string): string {
  if (noteDeckStorageFailure(err)) return DECK_STORAGE_DAMAGED_MESSAGE;
  switch (deckBridgeErrorCode(err)) {
    case 'locked':
      return DECK_LOCKED;
    case 'no-keyring':
      return DECK_NO_KEYRING;
    case 'resetting':
      return DECK_RESETTING;
    case 'storage-failed':
    case 'bad-value': {
      const detail = bridgeDetail(err);
      return detail || fallback;
    }
    default:
      return fallback;
  }
}

async function readLockState(bridge: DeckBridge): Promise<DeckLockState> {
  try {
    return await bridge.lock.state();
  } catch (err) {
    throw new Error(deckLockErrorMessage(err, LOCK_STATE_FAILED), { cause: err });
  }
}

export type SetupStep = { kind: 'refuse'; message: string } | { kind: 'notice' } | { kind: 'passcode' } | { kind: 'go' };

/** Why setup can't go ahead with this protection, or null when it can. Pure. */
export function setupRefusal(protection: SecretProtection): string | null {
  return protection === 'none' ? DECK_NO_KEYRING : null;
}

/** The next step before setup may go ahead. Pure. */
export function nextSetupStep(input: { protection: SecretProtection; noticeSeen: boolean; lock: Pick<DeckLockState, 'touchId' | 'passcodeSet'> }): SetupStep {
  const refusal = setupRefusal(input.protection);
  if (refusal) return { kind: 'refuse', message: refusal };
  if (!input.noticeSeen) return { kind: 'notice' };
  if (!input.lock.touchId && !input.lock.passcodeSet) return { kind: 'passcode' };
  return { kind: 'go' };
}

/** The notice sheet: `firstTime` asks to go on; from Settings it only informs. */
interface NoticeState {
  open: { firstTime: boolean; resolve: (accepted: boolean) => void } | null;
}

export const useKeysNotice = create<NoticeState>()(() => ({ open: null }));

export const keysNoticeSheet = {
  show(firstTime: boolean): Promise<boolean> {
    useKeysNotice.getState().open?.resolve(false);
    return new Promise((resolve) => useKeysNotice.setState({ open: { firstTime, resolve } }));
  },
  close(accepted: boolean): void {
    useKeysNotice.getState().open?.resolve(accepted);
    useKeysNotice.setState({ open: null });
  },
};

async function noticeSeen(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(NOTICE_SEEN_KEY)) === '1';
  } catch {
    return false;
  }
}

/**
 * Resolves true when setup may go ahead, false when the person stopped it (closed the notice or the
 * passcode sheet); rejects with the no-keyring refusal in plain words.
 */
export async function passDeckSetupGate(bridge: DeckBridge | null = deckBridge): Promise<boolean> {
  if (!bridge) return true;
  let acceptedNotice = false;
  for (;;) {
    const step = nextSetupStep({
      protection: await device.secrets.protection(),
      noticeSeen: acceptedNotice || (await noticeSeen()),
      lock: await readLockState(bridge),
    });
    switch (step.kind) {
      case 'refuse':
        throw new Error(step.message);
      case 'notice':
        if (!(await keysNoticeSheet.show(true))) return false;
        acceptedNotice = true;
        // Shown once: a failed write only means it shows again next time.
        await AsyncStorage.setItem(NOTICE_SEEN_KEY, '1').catch(() => undefined);
        break;
      case 'passcode':
        if (!(await deckPasscode.setUp(false))) return false;
        break;
      case 'go':
        return true;
    }
  }
}

/**
 * The refusal to show above setup buttons, which stay off while there is one: in the computer
 * deck on a computer with no keyring. Null on a phone, and until the deck has checked.
 */
export function useSetupRefusal(bridge: DeckBridge | null = deckBridge): string | null {
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge) return;
    let current = true;
    device.secrets.protection().then(
      (protection) => current && setRefusal(setupRefusal(protection)),
      // The setup gate checks again on a press and says what went wrong there.
      (err: unknown) => console.warn('deck keyring check:', err instanceof Error ? err.message : String(err)),
    );
    return () => {
      current = false;
    };
  }, [bridge]);
  return refusal;
}

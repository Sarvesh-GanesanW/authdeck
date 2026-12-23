/**
 * Tapping a 2FA key: unlock the vault if needed, then have the computer type the code's digits.
 * Uses the same status lamp, haptics and banners as any other key. In the computer deck where no
 * key can reach the app you were in (Wayland, or X11 without xdotool), the code is copied instead,
 * through the main process, which clears it after 30 seconds if it is still there.
 */
import type { VaultApi } from '../../auth/contract';
import { useAuthUi } from '../../auth/ui';
import { haptics } from '../../lib/haptics';
import { failureHint, RequestError } from '../../net/client';
import { connection } from '../../net/connection';
import { useLive } from '../../state/live';
import type { DeckKey } from '../../state/model';
import type { SecretClipboard } from '../../platform/adapters';
import { device } from '../../platform/device';
import { TAP_START } from '../../platform/deviceNoun';
import { COPIED_CODE_CLEAR_MS, COPIED_DETAIL, COPIED_TITLE } from '../computerDeck/deckWords';

/** How a code reaches the field: typed by the computer, or copied for the person to paste. */
export type OtpDelivery = 'type' | 'copy';

/**
 * Copy where the device can copy a secret (only the deck) and the computer said it can't move
 * focus (FocusInfo.supported false); unknown focus (offline, not reported yet) still types.
 */
export function otpDelivery(clipboard: SecretClipboard | null, focusSupported: boolean | undefined): OtpDelivery {
  return clipboard !== null && focusSupported === false ? 'copy' : 'type';
}

/** The computer refused to type because it can't reach the app you were in: the deck copies instead. */
export function copyAfterRefusal(clipboard: SecretClipboard | null, error: unknown): boolean {
  return clipboard !== null && error instanceof RequestError && error.code === 'unsupported';
}

/** Puts the code on the clipboard for 30 seconds; the text is never logged. */
export function copyCode(clipboard: SecretClipboard, code: string): Promise<void> {
  return clipboard.copySecret(code, COPIED_CODE_CLEAR_MS);
}

function plainMessage(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

function fail(keyId: string, title: string, detail?: string): void {
  haptics.error();
  useLive.getState().setKeyState(keyId, 'fail');
  useLive.getState().showToast({ tone: 'fail', title, detail });
}

export async function typeOtpCode(key: DeckKey, vault: VaultApi, computerName: string): Promise<void> {
  const live = useLive.getState();
  const accountId = key.otp?.accountId;
  if (!accountId || live.keyStates[key.id] === 'run') return;
  if (vault.status === 'none') {
    useAuthUi.getState().open('intro');
    return;
  }

  if (vault.status !== 'open') {
    try {
      await vault.unlock();
    } catch (e) {
      fail(key.id, plainMessage(e, 'The vault stayed locked.'), `${TAP_START} the key to try again.`);
      return;
    }
  }

  const clipboard = device.secretClipboard;
  // Copying needs no computer, so it comes before the offline check.
  if (clipboard && otpDelivery(clipboard, useLive.getState().focus?.supported) === 'copy') {
    await copyInstead(key, vault, accountId, clipboard);
    return;
  }

  // Offline the code still shows on the key (now unlocked), so it can be typed by hand.
  if (useLive.getState().status !== 'online') {
    haptics.warning();
    useLive.getState().setKeyState(key.id, 'fail');
    useLive
      .getState()
      .showToast({
        tone: 'info',
        title: `${computerName} is offline`,
        detail: 'Read the code on the key and type it yourself. AuthDeck keeps trying to reconnect.',
      });
    connection.wake();
    return;
  }

  useLive.getState().setKeyState(key.id, 'run');
  try {
    await vault.typeCode(accountId);
  } catch (e) {
    if (clipboard && copyAfterRefusal(clipboard, e)) {
      await copyInstead(key, vault, accountId, clipboard);
      return;
    }
    fail(key.id, plainMessage(e, 'The code was not typed.'), failureHint(e));
    return;
  }
  haptics.success();
  useLive.getState().setKeyState(key.id, 'ok');
  // After unlocking, the snapshot passed in predates the account list; the key's label names it.
  const account = vault.accounts.find((a) => a.id === accountId);
  useLive.getState().showToast({ tone: 'ok', title: account ? account.issuer || account.label : key.label, detail: `Typed the code on ${computerName}` });
}

async function copyInstead(key: DeckKey, vault: VaultApi, accountId: string, clipboard: SecretClipboard): Promise<void> {
  const current = vault.code(accountId);
  if (!current) {
    fail(key.id, 'The code was not copied.', 'Open the vault, then click the key again.');
    return;
  }
  try {
    await copyCode(clipboard, current.code);
  } catch {
    fail(key.id, "The code couldn't be copied.", 'Read it on the key and type it yourself.');
    return;
  }
  haptics.success();
  useLive.getState().setKeyState(key.id, 'ok');
  useLive.getState().showToast({ tone: 'ok', title: COPIED_TITLE, detail: COPIED_DETAIL });
}

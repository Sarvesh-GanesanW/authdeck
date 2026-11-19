/**
 * What the computer deck says that a phone never does: the notice about keys on this computer,
 * the move warning, the auto-lock rule and the copy fallback for 2FA codes. docs/computer-deck.md
 * quotes these; change both together.
 */
import type { DeckPlatform } from '../../platform/deckBridge';

export const KEYS_NOTICE_TITLE = 'Keys and secrets are on this computer';

const KEY_STORE: Record<DeckPlatform, string> = {
  macos: "this Mac's Keychain",
  windows: "Windows' data protection",
  linux: 'your keyring (GNOME Keyring or KWallet)',
};

/** The notice, in paragraphs, for this computer's key store. */
export function keysNotice(platform: DeckPlatform): string[] {
  const promptless =
    platform === 'macos'
      ? 'Another program gets a Keychain prompt before it can read them, but one allowed to control your Mac can still reach them.'
      : 'Any program running as you can read them without a prompt.';
  return [
    `Your 2FA keys and env set keys are kept by ${KEY_STORE[platform]}. Anyone who can sign in as you on this computer can get at them. ${promptless}`,
    "A phone keeps them apart from the computer they protect; a computer deck can't. If you have a phone, it is the safer place for them.",
    'Keep this computer locked when you step away, and free of malware.',
  ];
}

/** Said before a restore takes the vault off the device it is on now. */
export const MOVE_WARNING_TITLE = 'Move your codes to this computer?';
export const MOVE_WARNING =
  "Restoring here moves your codes to this computer. The phone or tablet they are on now stops showing them, and can't get them back without your recovery phrase. A vault lives on one device at a time.";

/** The deck's auto-lock rule (autoLock.ts), as Settings shows it. */
export const AUTO_LOCK_RULE =
  'The deck locks after 5 minutes without use, after 1 minute while its window is hidden or minimized, and at once when the computer locks or sleeps.';

/** A 2FA code copied where the deck can't type it (Wayland, or X11 without xdotool). */
export const COPIED_TITLE = 'Copied. Paste it into the field.';
export const COPIED_DETAIL = "AuthDeck can't type into other apps on this desktop. The code is cleared from the clipboard after 30 seconds if it's still there.";
/** How long a copied code stays on the clipboard. */
export const COPIED_CODE_CLEAR_MS = 30_000;

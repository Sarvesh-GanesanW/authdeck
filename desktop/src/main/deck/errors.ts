import { deckBridgeErrorMessage, type DeckBridgeErrorCode } from '../../shared/deckBridge.ts';

/** What every deck handler throws: the code survives IPC inside the message (deckBridgeErrorCode). */
export class DeckError extends Error {
  readonly code: DeckBridgeErrorCode;

  constructor(code: DeckBridgeErrorCode, detail: string, options?: { cause?: unknown }) {
    super(deckBridgeErrorMessage({ code, message: detail }), options);
    this.name = 'DeckError';
    this.code = code;
  }
}

/**
 * The computer's key store (safeStorage: Keychain, DPAPI, a Linux keyring) can't seal or open
 * right now, for example a locked keyring. Passing, so it is a 'storage-failed', never damage.
 */
export class KeyStoreUnavailableError extends Error {
  override name = 'KeyStoreUnavailableError';
}

const KEYRING_UNREACHABLE = "AuthDeck can't reach your keyring (the computer's key store) right now. Unlock it or sign in again, then try again.";

/** Plain words for the I/O failures a person can do something about; null for the rest. */
const ERRNO_WORDS: Record<string, string> = {
  ENOSPC: "This computer's disk is full. Free some space, then try again.",
  EDQUOT: 'Your disk quota on this computer is used up. Free some space, then try again.',
  EACCES: "AuthDeck Agent isn't allowed to use its deck folder. Check the permissions of your AuthDeck folder, then try again.",
  EPERM: "AuthDeck Agent isn't allowed to use its deck folder. Check the permissions of your AuthDeck folder, then try again.",
  EROFS: "The disk that holds AuthDeck's folder is read-only. Make it writable, then try again.",
  EIO: "This computer's disk reported an error. Check the disk, then try again.",
  EMFILE: 'AuthDeck Agent has too many files open. Quit it and open it again, then try again.',
};

/**
 * Turns a passing failure of the computer's storage (disk full, no permission, a locked keyring)
 * into a 'storage-failed' DeckError. The message names the cause where known, else what was being
 * done and the system's reason (a path or errno, never a value). A DeckError passes through, so a
 * 'storage-damaged' from below stays one.
 */
export function storageFailed(doing: string, err: unknown): DeckError {
  if (err instanceof DeckError) return err;
  if (err instanceof KeyStoreUnavailableError) return new DeckError('storage-failed', KEYRING_UNREACHABLE, { cause: err });
  const known = ERRNO_WORDS[(err as NodeJS.ErrnoException | null)?.code ?? ''];
  if (known) return new DeckError('storage-failed', `Could not ${doing}. ${known}`, { cause: err });
  const reason = err instanceof Error ? err.message : String(err);
  return new DeckError('storage-failed', `Could not ${doing}: ${reason}. Try again in a moment.`, { cause: err });
}

/**
 * The sealed record (or a sealed file) exists but can't be opened or read: real damage, not a
 * passing failure. The cause's message stays out of the text: a JSON parse error quotes what it
 * read, which is opened secret text.
 */
export function storageDamaged(file: string, err: unknown): DeckError {
  return new DeckError('storage-damaged', `${file} exists but can't be opened or read, or isn't in a format this version of AuthDeck Agent knows.`, { cause: err });
}

/** A write or read of storage that a reset retired; it is dropped, never written. */
export function storageRetired(): DeckError {
  return new DeckError('storage-failed', 'The deck was reset, so this change to its old storage was dropped.');
}

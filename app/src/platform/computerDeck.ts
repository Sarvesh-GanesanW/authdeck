/**
 * The device platform in the computer deck: the adapters over `window.authdeckDeck`
 * (deckBridge.ts), which the deck window's preload script exposes. Secrets are sealed by
 * safeStorage in AuthDeck Agent's main process, files sit in its deck folder, and app lock is
 * Touch ID or a deck passcode checked there.
 *
 * Names and paths are checked here as the main process checks them, so a mistake fails with a
 * plain message before it crosses IPC. Bridge failures arrive as `[deck:<code>] ...` messages;
 * the ones a person can act on (locked, no keyring, a passing storage failure such as a full
 * disk, a reset under way) become a StorageRefusal in plain words, and the rest keep their cause
 * for the log while the engine shows its own message.
 */
import type { DevicePlatform, OwnerCheck, PrivateFiles, SecretStore } from './adapters';
import {
  type DeckBridge,
  type DeckLockResult,
  DECK_STORAGE_DAMAGED_MESSAGE,
  MAX_DECK_WRITE_BYTES,
  deckBridgeErrorCode,
  deckFilePathProblem,
  isDeckSecretName,
} from './deckBridge';
import { noteDeckStorageFailure } from './deckStorageDamaged';
import { StorageRefusal } from './storageRefusal';

export const DECK_LOCKED = 'AuthDeck is locked on this computer. Unlock it, then try again.';
export const DECK_NO_KEYRING =
  'This computer has no keyring for AuthDeck to keep keys in. Install and unlock GNOME Keyring or KWallet, then try again.';
const DECK_FILES_FAILED = "AuthDeck couldn't use its files on this computer. Close the deck and open it again from AuthDeck Agent, then try again.";
export const DECK_NO_LOCK = 'Set a passcode for the deck in Settings to use app lock on this computer.';
export const DECK_PASSCODE_NEEDED = 'Enter the deck passcode to unlock.';
const UNLOCK_CANCELLED = 'Unlock was cancelled.';
const LOCK_FAILED = "AuthDeck couldn't check it's you on this computer. Close the deck and open it again from AuthDeck Agent, then try again.";
export const DECK_RESETTING = 'AuthDeck Agent is resetting the deck. It reloads in a moment.';

/** The main process's own words after the `[deck:<code>]` mark: for 'storage-failed' they name the cause. */
function bridgeDetail(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^\[deck:[a-z-]+\]\s*/, '');
}

/**
 * A bridge failure as the engine should see it: plain words where the person can act, else the
 * original. Only damaged storage puts the deck on its reset screen (deckStorageDamaged.ts); a
 * passing failure is said where it happened, in the main process's words.
 */
function translated(err: unknown): unknown {
  if (noteDeckStorageFailure(err)) return new StorageRefusal(DECK_STORAGE_DAMAGED_MESSAGE, { cause: err });
  switch (deckBridgeErrorCode(err)) {
    case 'locked':
      return new StorageRefusal(DECK_LOCKED, { cause: err });
    case 'no-keyring':
      return new StorageRefusal(DECK_NO_KEYRING, { cause: err });
    case 'storage-failed':
      return new StorageRefusal(bridgeDetail(err), { cause: err });
    case 'resetting':
      return new StorageRefusal(DECK_RESETTING, { cause: err });
    default:
      return err;
  }
}

async function bridged<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw translated(err);
  }
}

function checkedSecretName(name: string): string {
  if (!isDeckSecretName(name)) throw new Error('AuthDeck refused a secret name of its own: it has characters secure storage does not allow.');
  return name;
}

function secretsOver(bridge: DeckBridge): SecretStore {
  return {
    protection: () => bridged(() => bridge.secrets.protection()),
    getItem: (name) => bridged(() => bridge.secrets.get(checkedSecretName(name))),
    setItem: (name, value) => bridged(() => bridge.secrets.set(checkedSecretName(name), value)),
    deleteItem: (name) => bridged(() => bridge.secrets.delete(checkedSecretName(name))),
  };
}

function checkedPath(path: string, options?: { allowRoot?: boolean }): string {
  const problem = deckFilePathProblem(path, options);
  if (problem) throw new Error(`AuthDeck refused a file path of its own: ${problem}`);
  return path;
}

/** UTF-16 units per piece: at most 3 UTF-8 bytes each (a surrogate pair is 2 units for 4 bytes). */
const UNITS_PER_WRITE = Math.floor(MAX_DECK_WRITE_BYTES / 3);

/**
 * Text cut into pieces the bridge takes in one write each, never splitting a surrogate pair. A
 * vault log written fresh can pass one write's limit (an admin's quota is 12 MiB).
 */
export function writePieces(text: string, unitsPerPiece = UNITS_PER_WRITE): string[] {
  if (text.length <= unitsPerPiece) return [text];
  const pieces: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + unitsPerPiece, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    pieces.push(text.slice(start, end));
    start = end;
  }
  return pieces;
}

/** A file call whose bridge failure becomes a plain message; the raw text goes to the log only. */
async function fileCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    const plain = translated(err);
    if (plain instanceof StorageRefusal) throw plain;
    console.warn('deck files:', err instanceof Error ? err.message : String(err));
    throw new Error(DECK_FILES_FAILED, { cause: err });
  }
}

function filesOver(bridge: DeckBridge): PrivateFiles {
  return {
    async readText(path) {
      checkedPath(path);
      return fileCall(() => bridge.files.readText(path));
    },
    async writeText(path, text, options) {
      checkedPath(path);
      // Each piece after the first is appended; the engine's manifests and slots already treat a
      // file it hasn't committed yet as a leftover, so a write cut short between pieces is harmless.
      const [first, ...rest] = writePieces(text);
      await fileCall(async () => {
        await bridge.files.writeText(path, first!, options?.append ? { append: true } : undefined);
        for (const piece of rest) await bridge.files.writeText(path, piece, { append: true });
      });
    },
    async list(folder) {
      checkedPath(folder, { allowRoot: true });
      return fileCall(() => bridge.files.list(folder));
    },
    async remove(path) {
      checkedPath(path);
      await fileCall(() => bridge.files.remove(path));
    },
    async removeFolder(folder) {
      checkedPath(folder);
      await fileCall(() => bridge.files.removeFolder(folder));
    },
  };
}

/**
 * Where the deck asks for its passcode when the engine needs the owner and Touch ID can't prompt:
 * the deck's passcode sheet registers itself here. The sheet sends what is typed through `check`,
 * which answers null when it passed or the failure in plain words (a wrong passcode, the pause
 * after wrong tries), so the sheet can say so and stay open. It resolves true once a check passed,
 * or false when the person cancelled.
 */
export type DeckPasscodePrompt = (reason: string, check: (passcode: string) => Promise<string | null>) => Promise<boolean>;

let passcodePrompt: DeckPasscodePrompt | null = null;

/** Registers the passcode sheet (or null to remove it); returns the removal. */
export function setDeckPasscodePrompt(prompt: DeckPasscodePrompt | null): () => void {
  passcodePrompt = prompt;
  return () => {
    if (passcodePrompt === prompt) passcodePrompt = null;
  };
}

/** The deck's passcode sheet in "set" mode: resolves true once a passcode was saved. */
export type DeckPasscodeSetup = () => Promise<boolean>;

let passcodeSetup: DeckPasscodeSetup | null = null;

/** Registers the sheet that sets a passcode (or null to remove it); returns the removal. */
export function setDeckPasscodeSetup(setup: DeckPasscodeSetup | null): () => void {
  passcodeSetup = setup;
  return () => {
    if (passcodeSetup === setup) passcodeSetup = null;
  };
}

const SECOND_MS = 1000;
const MINUTE_MS = 60_000;

const counted = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
const waitWords = (ms: number) => (ms < MINUTE_MS ? counted(Math.ceil(ms / SECOND_MS), 'second') : counted(Math.ceil(ms / MINUTE_MS), 'minute'));

/** A failed unlock in plain words. Pure: `now` is passed in. */
export function lockFailureWords(result: Exclude<DeckLockResult, { ok: true }>, now: number): string {
  switch (result.failure) {
    case 'cancelled':
      return UNLOCK_CANCELLED;
    case 'wrong-passcode':
      return "That passcode didn't match. Try again.";
    case 'blocked': {
      const waitMs = (result.blockedUntil ?? now) - now;
      if (waitMs <= 0) return 'Too many wrong passcodes. Wait a moment, then try again.';
      return `Too many wrong passcodes. Try again in ${waitWords(waitMs)}.`;
    }
    case 'unavailable':
      return "This computer can't check Touch ID or the deck passcode right now. Try again.";
  }
}

/** A lock call whose bridge failure becomes a plain message; the raw text goes to the log only. */
async function lockCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    // The lock lives in the sealed record: a damaged one shows the reset screen here too.
    noteDeckStorageFailure(err);
    console.warn('deck lock:', err instanceof Error ? err.message : String(err));
    throw new Error(LOCK_FAILED, { cause: err });
  }
}

const APP_LOCK_FAILED = "App lock couldn't be changed on this computer. Close the deck and open it again from AuthDeck Agent, then try again.";
const APP_LOCK_NEEDS_UNLOCK = 'Unlock the deck first, then turn app lock off.';

function ownerOver(bridge: DeckBridge, now: () => number): OwnerCheck {
  /** One check of a typed passcode: null when it passed, else why not in plain words. */
  async function checkPasscode(reason: string, passcode: string): Promise<string | null> {
    const result = await lockCall(() => bridge.lock.confirm({ reason, passcode }));
    return result.ok ? null : lockFailureWords(result, now());
  }

  return {
    async deviceAuth() {
      try {
        const state = await bridge.lock.state();
        return { hardware: state.touchId, enrolled: state.touchId, passcode: state.passcodeSet, platform: bridge.platform };
      } catch {
        return { hardware: false, enrolled: false, passcode: false, platform: bridge.platform };
      }
    },
    async confirmOwner(reason, passcode) {
      const state = await lockCall(() => bridge.lock.state());
      if (!state.touchId && !state.passcodeSet) throw new Error(DECK_NO_LOCK);
      // Touch ID, or a passcode the caller already has: one check here.
      if (passcode !== undefined || state.touchId) {
        const result = await lockCall(() => bridge.lock.confirm(passcode === undefined ? { reason } : { reason, passcode }));
        if (!result.ok) throw new Error(lockFailureWords(result, now()));
        return;
      }
      // The passcode sheet checks each try itself, so a wrong one is said there and it stays open.
      if (!passcodePrompt) throw new Error(DECK_PASSCODE_NEEDED);
      const passed = await passcodePrompt(reason, (typed) => checkPasscode(reason, typed));
      if (!passed) throw new Error(UNLOCK_CANCELLED);
    },
    async needsPasscodeEntry() {
      try {
        return !(await bridge.lock.state()).touchId;
      } catch {
        return true;
      }
    },
    async applyAppLock(on) {
      const state = await lockCall(() => bridge.lock.state());
      if (state.enabled === on) return;
      const result = await lockCall(() => bridge.lock.setEnabled(on));
      if (result.ok) return;
      // Turning it off needs an unlock the main process still counts; it may have ended (sleep).
      throw new Error(!on && result.failure !== 'unavailable' ? APP_LOCK_NEEDS_UNLOCK : APP_LOCK_FAILED);
    },
    async offerLockSetup() {
      const state = await lockCall(() => bridge.lock.state());
      if (state.touchId || state.passcodeSet) return false;
      return passcodeSetup ? passcodeSetup() : false;
    },
    forgetUnlock: () => lockCall(() => bridge.lock.relock()),
  };
}

/** The adapters over one bridge. `now` is for the wording of a passcode pause only. */
export function computerDeckPlatform(bridge: DeckBridge, now: () => number = Date.now): DevicePlatform {
  return {
    runtime: 'computer-deck',
    secrets: secretsOver(bridge),
    files: filesOver(bridge),
    owner: ownerOver(bridge, now),
    attention: { request: (attention) => bridge.window.requestAttention(attention) },
    secretClipboard: { copySecret: (text, clearAfterMs) => bridge.clipboard.writeSecret(text, clearAfterMs) },
    identity: { deviceName: () => `${bridge.computerName} (computer deck)`, deviceForm: () => 'computer', lockPlatform: () => bridge.platform },
  };
}

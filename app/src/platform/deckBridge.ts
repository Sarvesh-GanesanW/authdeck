/**
 * The computer deck's bridge: what the deck window inside AuthDeck Agent (desktop) may ask of
 * the app's main process, and nothing more. The deck is the app's web build; its preload script
 * exposes one object, `window.authdeckDeck`, of this shape (contextIsolation on, sandbox on).
 *
 * Two identical copies: app/src/platform/deckBridge.ts and desktop/src/shared/deckBridge.ts
 * (`node scripts/check-protocol.mjs` checks they match). Types and pure checks only, no imports,
 * so both sides compile it as is.
 *
 * Rules every method keeps:
 * - Secrets and files are scoped to the deck's own store in the main process. A name or path is
 *   checked here (isDeckSecretName, deckFilePathProblem) and again in the main process; nothing
 *   else on disk is reachable.
 * - Secrets are sealed with Electron safeStorage (macOS Keychain, Windows DPAPI, Linux Secret
 *   Service or KWallet). Where Linux has no keyring (`protection: 'none'`), the main process
 *   refuses every secret but the link key, so 2FA and env sets can't be set up there.
 * - With app lock on, the main process refuses LOCKED secrets (isLockedDeckSecret) until an
 *   unlock passes, and forgets that unlock when the computer locks or sleeps, or the deck asks.
 * - Every call resolves or rejects with a DeckBridgeError; none takes a callback from the page
 *   except the event subscriptions, which return their unsubscribe.
 */

/** The name the preload script exposes the bridge under (`window.authdeckDeck`). */
export const DECK_BRIDGE_GLOBAL = 'authdeckDeck';
/** Bumped when a method changes shape; the deck refuses to start on a bridge it doesn't know. */
export const DECK_BRIDGE_VERSION = 1;

export type DeckPlatform = 'macos' | 'windows' | 'linux';

export interface DeckBridge {
  readonly version: typeof DECK_BRIDGE_VERSION;
  readonly platform: DeckPlatform;
  /** The computer's name, for the device name the agent lists ("<name> (computer deck)"). */
  readonly computerName: string;
  readonly agent: DeckAgentBridge;
  readonly secrets: DeckSecretStore;
  readonly files: DeckFileStore;
  readonly lock: DeckLock;
  readonly window: DeckWindow;
  readonly clipboard: DeckClipboard;
  readonly deck: DeckReset;
}

// ---------------------------------------------------------------------------
// The agent in the same app
// ---------------------------------------------------------------------------

/** Where the agent in this app listens: always loopback, never a network scan. */
export interface DeckAgentAddress {
  host: '127.0.0.1';
  port: number;
}

/**
 * A pairing code made for the deck: the main process opens the agent's ordinary pairing window
 * and hands the deck what its QR code carries (`pairUrl`, authdeck://pair?...) and its PIN. The
 * deck pairs with the link (the computer's key proven by the code), and only falls back to the
 * PIN when the link pairing fails for a reason other than a refusal. The main process closes the
 * pairing window once the deck paired, failed, or 60 seconds passed. Neither value is logged.
 */
export interface DeckPairingTicket {
  pairUrl: string;
  pin: string;
  closesAt: number;
}

export interface DeckAgentBridge {
  /** Rejects with code 'agent-not-running' while the agent is starting or failed to start. */
  address(): Promise<DeckAgentAddress>;
  /**
   * Opens pairing for this deck, once per time a person asked for it. Main arms one ticket when
   * the person opens the deck while it isn't paired (Open Deck in the tray, unless this computer
   * unpaired the deck; "Open a deck here" in the agent window), or confirms
   * askToPairAgain(). The ticket is single use and the arming lapses with the pairing window
   * (60 seconds), so an unpaired deck can't pair itself again on its own.
   *
   * Rejects with 'not-armed' when no person asked; with 'pairing-busy' while the pairing view in
   * the agent window is open for another device, so a code shown there is never handed over too.
   */
  pairingTicket(): Promise<DeckPairingTicket>;
  /**
   * Asks the person, in a native dialog on the deck window, "Pair this deck with AuthDeck
   * Agent?" (Pair / Cancel, Cancel the default); the same words first time or again. Resolves
   * true and arms one ticket on Pair; resolves false on Cancel, which also ends any arming left
   * from before. A second call while the dialog is open joins it; it shows no second dialog.
   */
  askToPairAgain(): Promise<boolean>;
  /** Tells the main process the ticket is used up (paired or failed); it closes pairing at once. */
  pairingDone(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Secrets (what expo-secure-store holds on a phone)
// ---------------------------------------------------------------------------

/** How the main process seals secrets on this computer (Electron safeStorage's backend). */
export type DeckSecretProtection = 'keychain' | 'dpapi' | 'secret-service' | 'kwallet' | 'none';

export interface DeckSecretStore {
  protection(): Promise<DeckSecretProtection>;
  /** Null when there is no such secret. */
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

/** expo-secure-store's own key rule, kept so the phone's names work unchanged. */
const SECRET_NAME = /^[A-Za-z0-9._-]{1,128}$/;
/** Large enough for the biggest value the app keeps in secure storage (remembered heads). */
export const MAX_DECK_SECRET_BYTES = 256 * 1024;
/** Readable without unlocking: the deck keys must work while the vault is locked. */
export const UNLOCKED_DECK_SECRETS: readonly string[] = ['authdeck_link_v1'];

export function isDeckSecretName(name: unknown): name is string {
  return typeof name === 'string' && SECRET_NAME.test(name);
}

/** True for a secret the main process withholds while app lock is on and the deck is locked. */
export function isLockedDeckSecret(name: string): boolean {
  return !UNLOCKED_DECK_SECRETS.includes(name);
}

// ---------------------------------------------------------------------------
// Files (what expo-file-system's document folder holds on a phone)
// ---------------------------------------------------------------------------

/**
 * The deck's private folder in the main process. Paths are relative, '/'-separated, at most
 * MAX_DECK_PATH_DEPTH segments of SAFE_SEGMENT. Writes are atomic (temp file, fsync, rename);
 * an append is fsynced before it resolves. Nothing here is secret (vault logs are signed and
 * encrypted; env set copies keep values sealed), so files are not sealed, only kept private
 * (mode 0600 in a 0700 folder; the user's profile folder on Windows).
 */
export interface DeckFileStore {
  /** Null when the file doesn't exist. */
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string, options?: { append?: boolean }): Promise<void>;
  /** File names directly in `folder` ('' for the root); empty when the folder doesn't exist. */
  list(folder: string): Promise<string[]>;
  /** Does nothing when the file doesn't exist. */
  remove(path: string): Promise<void>;
  /** Removes the folder and everything in it; does nothing when it doesn't exist. */
  removeFolder(folder: string): Promise<void>;
}

const SAFE_SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;
/** Windows reserves these device names in any case, with or without an extension. */
const WINDOWS_RESERVED_SEGMENT = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i;
export const MAX_DECK_PATH_DEPTH = 4;
/** One write's limit: a vault log may reach its quota, but never in one write. */
export const MAX_DECK_WRITE_BYTES = 8 * 1024 * 1024;

/** Why a path is refused, or null when it is a fine path inside the deck's folder. */
export function deckFilePathProblem(path: unknown, { allowRoot = false }: { allowRoot?: boolean } = {}): string | null {
  if (typeof path !== 'string') return 'The path is not text.';
  if (path === '') return allowRoot ? null : 'The path is empty.';
  const segments = path.split('/');
  if (segments.length > MAX_DECK_PATH_DEPTH) return 'The path is too deep.';
  // SAFE_SEGMENT can't start with a dot, so '.' and '..' never pass.
  if (!segments.every((segment) => SAFE_SEGMENT.test(segment))) return 'The path has a part that is empty, starts with a dot or has other characters.';
  if (segments.some((segment) => segment.endsWith('.') || WINDOWS_RESERVED_SEGMENT.test(segment))) {
    return 'The path has a part that ends with a dot or uses a reserved name.';
  }
  return null;
}

// ---------------------------------------------------------------------------
// App lock
// ---------------------------------------------------------------------------

/** What this computer can confirm the owner with. Windows Hello is not offered yet. */
export interface DeckLockState {
  /** Touch ID can prompt now (systemPreferences.canPromptTouchID). */
  touchId: boolean;
  /** A deck passcode is set. */
  passcodeSet: boolean;
  /** App lock is on: LOCKED secrets need an unlock first. */
  enabled: boolean;
  /** The deck passed an unlock and the main process hands out LOCKED secrets. */
  unlocked: boolean;
  /** After wrong passcodes: no passcode is checked before this time (ms since the epoch). */
  passcodeBlockedUntil: number | null;
}

export type DeckLockFailure = 'cancelled' | 'wrong-passcode' | 'blocked' | 'unavailable';
export type DeckLockResult = { ok: true } | { ok: false; failure: DeckLockFailure; blockedUntil?: number };

/** The shortest passcode the main process accepts. */
export const MIN_DECK_PASSCODE_LENGTH = 6;
export const MAX_DECK_PASSCODE_LENGTH = 128;

export interface DeckLock {
  state(): Promise<DeckLockState>;
  /**
   * Confirms the owner: Touch ID when it can prompt and no passcode is given, else the passcode
   * (slow KDF in the main process, with a growing pause after wrong ones). On success the deck
   * counts as unlocked until relock() or the computer locks or sleeps.
   */
  confirm(input: { reason: string; passcode?: string }): Promise<DeckLockResult>;
  /** Sets or changes the passcode; `current` is needed when one is set. */
  setPasscode(input: { current: string | null; next: string }): Promise<DeckLockResult>;
  /** Turns app lock on or off. Turning it off needs an unlocked deck. */
  setEnabled(enabled: boolean): Promise<DeckLockResult>;
  /** Forgets the unlock (the vault's auto-lock, or Lock now). */
  relock(): Promise<void>;
  /** The main process relocked (computer locked or slept). */
  onRelocked(listener: () => void): () => void;
}

// ---------------------------------------------------------------------------
// The window
// ---------------------------------------------------------------------------

/** Why the deck asks to be seen while it may be hidden (the window closed to the tray). */
export type DeckAttentionReason = 'env-release' | 'env-join' | 'env-change' | 'vault-approve';

export interface DeckAttention {
  reason: DeckAttentionReason;
  /** The notification's title: names the set and the computer, never a value or a command line. */
  title: string;
  /**
   * Not shown. The main process writes the notification's text for each reason, so a command line
   * or its arguments never reach a notification. Optional, and ignored when sent.
   */
  body?: string;
}

export interface DeckWindow {
  /**
   * Brings the deck window forward without taking keyboard focus (showInactive), and posts a
   * notification whose click shows and focuses the deck.
   */
  requestAttention(attention: DeckAttention): Promise<void>;
  /**
   * Keeps the window out of screenshots and screen sharing while a recovery phrase or codes are
   * on screen (BrowserWindow.setContentProtection: macOS and Windows; Linux can't, so it resolves
   * false there and the deck doesn't claim it).
   */
  protectContent(on: boolean): Promise<boolean>;
  /** Whether the deck window is on screen; the deck stays alive while hidden. */
  isVisible(): Promise<boolean>;
  onVisibilityChanged(listener: (visible: boolean) => void): () => void;
}

// ---------------------------------------------------------------------------
// Clipboard
// ---------------------------------------------------------------------------

/**
 * A 2FA code copied where no key can type it (Wayland, or X11 without xdotool). The main process
 * writes it to the system clipboard and, after `clearAfterMs`, clears the clipboard only if it
 * still holds exactly that text, so nothing the person copied since is wiped. A new secret
 * replaces the pending clear; quitting clears a pending one that is still on the clipboard. The
 * text is never logged.
 */
export interface DeckClipboard {
  writeSecret(text: string, clearAfterMs: number): Promise<void>;
}

/** A 2FA code, with room for the longest codes some services use. */
export const MAX_DECK_CLIPBOARD_SECRET_LENGTH = 16;
export const MIN_DECK_CLIPBOARD_CLEAR_MS = 1_000;
export const MAX_DECK_CLIPBOARD_CLEAR_MS = 120_000;

/** Why a clipboard secret is refused, or null when the main process takes it. */
export function deckClipboardSecretProblem(text: unknown, clearAfterMs: unknown): string | null {
  if (typeof text !== 'string' || text.length === 0) return 'Only a code as text can be copied.';
  if ([...text].length > MAX_DECK_CLIPBOARD_SECRET_LENGTH) return `A copied code can be at most ${MAX_DECK_CLIPBOARD_SECRET_LENGTH} characters.`;
  if (typeof clearAfterMs !== 'number' || !Number.isInteger(clearAfterMs) || clearAfterMs < MIN_DECK_CLIPBOARD_CLEAR_MS || clearAfterMs > MAX_DECK_CLIPBOARD_CLEAR_MS) {
    return `The clipboard is cleared after 1 to ${MAX_DECK_CLIPBOARD_CLEAR_MS / 1000} seconds.`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

export interface DeckReset {
  /**
   * Asks the person, in a native dialog on the deck window, "Reset the deck?" (Reset / Cancel,
   * Cancel the default); the page can never reset without that confirmation. On Reset the main
   * process forgets the deck's storage on this computer (its 2FA vault, env set keys, settings and
   * browser storage) and unpairs it, and closes the deck window, showing the AuthDeck Agent window
   * instead, where the person opens a deck again. From the confirmation until the reset is done,
   * every other call rejects with 'resetting'. Resolves false on Cancel, having changed nothing. Rejects with
   * 'agent-not-running' while the agent isn't running (nothing is asked or changed then). A
   * second call while the dialog is open joins it; it shows no second dialog.
   */
  askToReset(): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type DeckBridgeErrorCode =
  | 'agent-not-running'
  | 'pairing-busy'
  | 'not-armed'
  | 'bad-name'
  | 'bad-path'
  | 'too-large'
  | 'bad-value'
  | 'locked'
  | 'no-keyring'
  /**
   * A passing failure: the disk is full, a permission or I/O error, the keyring can't be reached.
   * The message names the cause where known; the same call may work later.
   */
  | 'storage-failed'
  /**
   * Real damage: the sealed record or a sealed file exists but can't be unsealed or parsed, or
   * is in a format this version doesn't know. Nothing that needs it works until the deck is reset.
   */
  | 'storage-damaged'
  /** A reset the deck page asked for is running; every call is refused until it is done. */
  | 'resetting';

/**
 * What the deck shows when a call rejects with 'storage-damaged': the way out when its sealed
 * storage can't be read (the main process refuses everything rather than guess).
 */
export const DECK_STORAGE_DAMAGED_MESSAGE = "This deck's storage on this computer is damaged, so its keys can't be read. Reset the deck to start again; restore your 2FA with your recovery phrase afterwards.";

/** What a bridge call rejects with, after the trip through IPC (an Error with `code`). */
export interface DeckBridgeError {
  code: DeckBridgeErrorCode;
  message: string;
}

/** Reads the code back out of a rejected call (Electron keeps only the message across IPC). */
export function deckBridgeErrorCode(err: unknown): DeckBridgeErrorCode | null {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const match = /\[deck:([a-z-]+)\]/.exec(message);
  return (match?.[1] as DeckBridgeErrorCode | undefined) ?? null;
}

/** The message the main process throws, so deckBridgeErrorCode can read the code back. */
export function deckBridgeErrorMessage(error: DeckBridgeError): string {
  return `[deck:${error.code}] ${error.message}`;
}

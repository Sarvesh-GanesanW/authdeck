/**
 * What the app needs from the device it runs on, as interfaces, so one engine runs on a phone
 * (expo-secure-store, expo-file-system, expo-local-authentication) and in the computer deck
 * (the main process of AuthDeck Agent, through deckBridge.ts). The browser build keeps its
 * sample vault and env sets and uses none of these for them.
 *
 * Implementations (slice A): ./native.ts wraps the Expo modules exactly as the engine uses them
 * today; ./computerDeck.ts wraps the bridge. ./device.ts picks one by appRuntime() and is the
 * only module the engine imports. Nothing outside src/platform imports expo-secure-store,
 * expo-file-system or expo-local-authentication for these jobs once slice A lands.
 */
import { DECK_BRIDGE_GLOBAL, DECK_BRIDGE_VERSION, type DeckAttention, type DeckBridge, type DeckSecretProtection } from './deckBridge';

/** Where the app runs: a phone or tablet, the computer deck, or a plain browser (samples only). */
export type AppRuntime = 'native' | 'computer-deck' | 'browser';

/**
 * Decides the runtime from the React Native platform and the page's globals. Pure: callers pass
 * Platform.OS and globalThis. A bridge of another version counts as a browser, so a deck that
 * doesn't match its app shows samples rather than writing in a shape the main process won't read.
 */
export function appRuntime(os: string, globals: object): AppRuntime {
  if (os !== 'web') return 'native';
  return deckBridgeIn(globals) ? 'computer-deck' : 'browser';
}

/** The bridge, when the page runs in the computer deck. */
export function deckBridgeIn(globals: object): DeckBridge | null {
  const bridge = (globals as Record<string, unknown>)[DECK_BRIDGE_GLOBAL] as Partial<DeckBridge> | undefined;
  return bridge?.version === DECK_BRIDGE_VERSION ? (bridge as DeckBridge) : null;
}

/**
 * Secure storage for small secrets, keyed by expo-secure-store's names (`authdeck_link_v1`,
 * `authdeck_device_v1`, `authdeck_keys_<vault>`, `authdeck_env_keys_<set>` ...). Phone: Keychain
 * or Keystore "when unlocked, this device only". Deck: sealed by safeStorage in the main process.
 * Failures reject; callers turn them into their own plain messages as they do today.
 */
export interface SecretStore {
  /** How strongly secrets are kept here; the deck refuses 2FA and env sets on 'none'. */
  protection(): Promise<SecretProtection>;
  getItem(name: string): Promise<string | null>;
  setItem(name: string, value: string): Promise<void>;
  deleteItem(name: string): Promise<void>;
}

/**
 * 'device': a phone's Keychain or Keystore. 'browser-storage': the plain browser build, where only
 * the link key is ever stored (AsyncStorage, as linkIdentity.ts does today, KEY_IN_BROWSER_NOTICE).
 * The rest: the deck's safeStorage backend.
 */
export type SecretProtection = 'device' | 'browser-storage' | DeckSecretProtection;

/**
 * The app's private folder, asynchronous everywhere (the deck's files live in another process).
 * Paths follow deckBridge.ts deckFilePathProblem on both runtimes, so code that works on one
 * works on the other. Phone root: Paths.document. Deck root: the main process's deck folder.
 * localFiles.ts, lostOwnLine.ts and env/storage.ts move to this from expo-file-system.
 */
export interface PrivateFiles {
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string, options?: { append?: boolean }): Promise<void>;
  list(folder: string): Promise<string[]>;
  remove(path: string): Promise<void>;
  removeFolder(folder: string): Promise<void>;
}

/**
 * Confirming the owner for app lock. Mirrors what secrets.ts does today (deviceAuth and
 * confirmOwner) so appLock.ts's pure rules stay as they are. On the deck, `passcode` is what the
 * person typed in the deck's passcode sheet; a phone never needs it.
 */
export interface OwnerCheck {
  /** Never throws. On the deck: hardware/enrolled = Touch ID can prompt, passcode = a deck passcode is set. */
  deviceAuth(): Promise<{ hardware: boolean; enrolled: boolean; passcode: boolean; platform: string }>;
  /** Resolves when the person passed; rejects with a plain message (cancelled, wrong, blocked). */
  confirmOwner(promptMessage: string, passcode?: string): Promise<void>;
  /** True when this runtime asks for the passcode inside the app (the deck without Touch ID). */
  needsPasscodeEntry(): Promise<boolean>;
  /**
   * Makes the device's own gate match the vault's app lock. The deck's gate is in AuthDeck
   * Agent's main process, which then withholds secrets until an unlock; a phone has no such gate,
   * so it does nothing there. Rejects with a plain message.
   */
  applyAppLock(on: boolean): Promise<void>;
  /**
   * Where the device has nothing to unlock with, offers to set something up in the app and
   * resolves true once it is (the computer deck's passcode). A phone's lock is set up in its
   * system settings, so it resolves false there and the caller says where.
   */
  offerLockSetup(): Promise<boolean>;
  /** Ends an unlock the device's gate remembers (the vault locked). Nothing to do on a phone. */
  forgetUnlock(): Promise<void>;
}

/** What the deck asks of its window; a no-op on a phone, where the app is in front when it acts. */
export interface Attention {
  request(attention: DeckAttention): Promise<void>;
}

/**
 * Copying a secret where no key can type it (the computer deck on Wayland, or X11 without xdotool).
 * The copy is cleared after `clearAfterMs` if the clipboard still holds it. Only the deck has one.
 */
export interface SecretClipboard {
  copySecret(text: string, clearAfterMs: number): Promise<void>;
}

/** Facts about this install the pairing request and the wording need. */
export interface DeviceIdentity {
  /** "Pixel 9", "iPad", "<computer> (computer deck)", "AuthDeck in a browser". */
  deviceName(): string;
  /** The pairing form; undefined when unknown (the agent then shows no form). */
  deviceForm(): 'phone' | 'tablet' | 'computer' | undefined;
  /** The system the unlock wording is for (lockWords.ts): Platform.OS on a phone, the computer's in the deck. */
  lockPlatform(): string;
}

/** The one object src/platform/device.ts exports for the runtime it runs in. */
export interface DevicePlatform {
  runtime: AppRuntime;
  secrets: SecretStore;
  files: PrivateFiles;
  owner: OwnerCheck;
  attention: Attention;
  identity: DeviceIdentity;
  /** Null where codes are always typed (a phone) or never real (a plain browser). */
  secretClipboard: SecretClipboard | null;
}

/**
 * The device's own unlock, in plain words for its platform (iOS: Face ID and a passcode;
 * Android: fingerprint, face unlock and the screen lock; the computer deck: Touch ID on a Mac, and
 * a passcode for the deck everywhere). Pure: callers pass the platform (device.identity
 * .lockPlatform()), so the app-lock rules stay testable without React Native.
 */
export type LockPlatform = 'ios' | 'android' | 'macos' | 'windows' | 'linux' | string | undefined;

/** The computer deck's platforms, as its bridge reports them. */
const DECK_PLATFORMS: ReadonlySet<string> = new Set(['macos', 'windows', 'linux']);

/** True for the computer deck, whose unlock is Touch ID or a passcode set in AuthDeck, not the system's. */
export function isDeckLockPlatform(platform: LockPlatform): boolean {
  return platform !== undefined && DECK_PLATFORMS.has(platform);
}

/** "Face ID or your passcode" / "your fingerprint, face or screen lock" / "Touch ID or the deck passcode". */
export function deviceUnlockWords(platform: LockPlatform): string {
  if (platform === 'macos') return 'Touch ID or the deck passcode';
  if (isDeckLockPlatform(platform)) return 'the deck passcode';
  return platform === 'ios' ? 'Face ID or your passcode' : 'your fingerprint, face or screen lock';
}

/** What to set up in the device settings: "Face ID or a passcode" / "a fingerprint, face unlock or screen lock". */
export function deviceUnlockSetupWords(platform: LockPlatform): string {
  if (platform === 'macos') return 'Touch ID or a deck passcode';
  if (isDeckLockPlatform(platform)) return 'a deck passcode';
  return platform === 'ios' ? 'Face ID or a passcode' : 'a fingerprint, face unlock or screen lock';
}

/**
 * Where to set it up, as the start of a sentence: the device settings on a phone; on the computer
 * deck, the deck passcode in AuthDeck's own Settings (and Touch ID in System Settings on a Mac).
 */
export function unlockSetupSentence(platform: LockPlatform): string {
  if (platform === 'macos') return 'Turn on Touch ID in System Settings, or set a deck passcode under Settings > Authenticator';
  if (isDeckLockPlatform(platform)) return 'Set a deck passcode under Settings > Authenticator';
  return `Set up ${deviceUnlockSetupWords(platform)} in your device settings`;
}

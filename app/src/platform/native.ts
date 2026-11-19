/**
 * The device platform on a phone or tablet: expo-secure-store, expo-file-system and
 * expo-local-authentication, used exactly as the engine used them before the computer deck (the
 * same store names and options, the same folders under Paths.document, the same prompt), so a
 * phone keeps every key and file it already has.
 *
 * Why the lock is a LocalAuthentication prompt rather than secure-store's requireAuthentication:
 * that option binds items to the current biometric set with no passcode fallback (iOS
 * .biometryCurrentSet; Android BIOMETRIC_STRONG with keys invalidated on enrolment), so adding a
 * fingerprint or a new face would destroy the device's vault keys, and devices with only a
 * passcode could not use app lock at all. Items are instead stored "when unlocked, this device
 * only" (never in backups or on another device), and the app asks for Face ID, a fingerprint or
 * the device passcode before it reads them into memory.
 */
import * as Device from 'expo-device';
import { Directory, File, Paths } from 'expo-file-system';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { canAuthenticate } from '../auth/engine/appLock';
import { deviceUnlockSetupWords, deviceUnlockWords } from '../auth/engine/lockWords';
import type { DevicePlatform, OwnerCheck, PrivateFiles, SecretStore } from './adapters';
import { deckFilePathProblem } from './deckBridge';

/** Keychain or Keystore "when unlocked, this device only": never in backups or on another device. */
export const NATIVE_STORE_OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

const nativeSecrets: SecretStore = {
  protection: async () => 'device',
  getItem: (name) => SecureStore.getItemAsync(name, NATIVE_STORE_OPTIONS),
  setItem: (name, value) => SecureStore.setItemAsync(name, value, NATIVE_STORE_OPTIONS),
  deleteItem: (name) => SecureStore.deleteItemAsync(name, NATIVE_STORE_OPTIONS),
};

/** The path's segments, refused as the deck refuses it, so code that works here works there. */
function segmentsOf(path: string, options?: { allowRoot?: boolean }): string[] {
  const problem = deckFilePathProblem(path, options);
  if (problem) throw new Error(`AuthDeck refused a file path of its own: ${problem}`);
  return path === '' ? [] : path.split('/');
}

const folderAt = (segments: string[]) => new Directory(Paths.document, ...segments);

/**
 * Files under Paths.document. expo-file-system (58) has no fsync and no atomic rename (it deletes
 * the destination first), which is why the engine commits through manifests and slots of its own.
 */
const nativeFiles: PrivateFiles = {
  async readText(path) {
    const file = new File(Paths.document, ...segmentsOf(path));
    return file.exists ? await file.text() : null;
  },
  async writeText(path, text, options) {
    const segments = segmentsOf(path);
    const parent = folderAt(segments.slice(0, -1));
    if (!parent.exists) parent.create({ intermediates: true, idempotent: true });
    const file = new File(parent, segments[segments.length - 1]!);
    await (options?.append ? file.write(text, { append: true }) : file.write(text));
  },
  async list(folder) {
    const dir = folderAt(segmentsOf(folder, { allowRoot: true }));
    if (!dir.exists) return [];
    // Only names a path may carry, as the deck lists them: anything else was never written by the app.
    return dir.list().flatMap((entry) => (entry instanceof File && deckFilePathProblem(entry.name) === null ? [entry.name] : []));
  },
  async remove(path) {
    const file = new File(Paths.document, ...segmentsOf(path));
    if (file.exists) file.delete();
  },
  async removeFolder(folder) {
    const dir = folderAt(segmentsOf(folder));
    if (dir.exists) dir.delete();
  },
};

const PROMPT_FAILURES: Partial<Record<LocalAuthentication.LocalAuthenticationError, string>> = {
  user_cancel: 'Unlock was cancelled.',
  system_cancel: 'Unlock was interrupted. Try again.',
  app_cancel: 'Unlock was interrupted. Try again.',
  lockout: `Too many failed attempts. Unlock your device with its ${Platform.OS === 'ios' ? 'passcode' : 'screen lock'}, then try again.`,
  not_enrolled: `Set up ${deviceUnlockSetupWords(Platform.OS)} in your device settings to use app lock.`,
  passcode_not_set: `Set ${Platform.OS === 'ios' ? 'a passcode' : 'a screen lock'} in your device settings to use app lock.`,
  not_available: `This device can't check ${deviceUnlockWords(Platform.OS)} right now.`,
  authentication_failed: "That didn't match. Try again.",
};

const nativeOwner: OwnerCheck = {
  async deviceAuth() {
    try {
      const [hardware, enrolled, level] = await Promise.all([
        LocalAuthentication.hasHardwareAsync(),
        LocalAuthentication.isEnrolledAsync(),
        LocalAuthentication.getEnrolledLevelAsync(),
      ]);
      return { hardware, enrolled, passcode: level !== LocalAuthentication.SecurityLevel.NONE, platform: Platform.OS };
    } catch {
      return { hardware: false, enrolled: false, passcode: false, platform: Platform.OS };
    }
  },
  async confirmOwner(promptMessage) {
    if (!canAuthenticate(await nativeOwner.deviceAuth())) throw new Error(PROMPT_FAILURES.not_enrolled);
    const result = await LocalAuthentication.authenticateAsync({ promptMessage, cancelLabel: 'Cancel', disableDeviceFallback: false });
    if (result.success) return;
    throw new Error(PROMPT_FAILURES[result.error] ?? "Couldn't confirm it's you. Try again.");
  },
  // The system prompt asks for the device passcode itself.
  needsPasscodeEntry: async () => false,
  // App lock on a phone is the prompt alone: the Keychain or Keystore has no gate to keep in step.
  applyAppLock: async () => undefined,
  offerLockSetup: async () => false,
  forgetUnlock: async () => undefined,
};

export const nativePlatform: DevicePlatform = {
  runtime: 'native',
  secrets: nativeSecrets,
  files: nativeFiles,
  owner: nativeOwner,
  // The app is in front whenever it acts on a phone.
  attention: { request: async () => undefined },
  secretClipboard: null,
  identity: {
    deviceName: () => Device.deviceName ?? Device.modelName ?? 'AuthDeck tablet',
    deviceForm: () => {
      if (Device.deviceType === Device.DeviceType.PHONE) return 'phone';
      if (Device.deviceType === Device.DeviceType.TABLET) return 'tablet';
      return undefined;
    },
    lockPlatform: () => Platform.OS,
  },
};

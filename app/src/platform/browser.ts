/**
 * The device platform in a plain browser (the web build outside the computer deck). It shows the
 * sample vault and env sets, so the engine never runs here: the only secret it keeps is the link
 * key, in the browser's site storage as it always has (KEY_IN_BROWSER_NOTICE), and there are no
 * private files and no owner check.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { DevicePlatform, PrivateFiles } from './adapters';

const NO_FILES = 'A browser keeps no AuthDeck files. Use the AuthDeck app on a phone, or the deck in AuthDeck Agent.';

const refuse = async (): Promise<never> => {
  throw new Error(NO_FILES);
};

const noFiles: PrivateFiles = { readText: refuse, writeText: refuse, list: refuse, remove: refuse, removeFolder: refuse };

export const browserPlatform: DevicePlatform = {
  runtime: 'browser',
  secrets: {
    protection: async () => 'browser-storage',
    getItem: (name) => AsyncStorage.getItem(name),
    setItem: (name, value) => AsyncStorage.setItem(name, value),
    deleteItem: (name) => AsyncStorage.removeItem(name),
  },
  files: noFiles,
  owner: {
    deviceAuth: async () => ({ hardware: false, enrolled: false, passcode: false, platform: 'web' }),
    confirmOwner: async () => {
      throw new Error("A browser can't confirm it's you. Use the AuthDeck app on a phone, or the deck in AuthDeck Agent.");
    },
    needsPasscodeEntry: async () => false,
    applyAppLock: async () => undefined,
    offerLockSetup: async () => false,
    forgetUnlock: async () => undefined,
  },
  attention: { request: async () => undefined },
  secretClipboard: null,
  identity: { deviceName: () => 'AuthDeck in a browser', deviceForm: () => undefined, lockPlatform: () => 'web' },
};

/**
 * This device as the phone that says yes to sign-ins to Groundwork: yes.ts (the shared part, copied
 * from Groundwork) with this device's random numbers, Ed25519 and secure storage.
 *
 * Every account gets a key of its own. The keys are made here and kept "when unlocked, this device
 * only", so they are in no backup and on no other device, and nothing hands them out. They have
 * nothing to do with the vault's keys: saying yes to a sign-in never opens a code or a secret.
 */
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { ed25519 } from '@noble/curves/ed25519.js';

import { fromBase64Url, takeRandom, toBase64Url, utf8Encode } from '../vault/bytes';
import { sign } from '../vault/crypto';
import { YesPhone, type Tools } from './yes';

const NAME = 'authdeck_yes_v1';
const STORE_OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/** A browser has no storage that scripts cannot read, so only the apps on a phone or tablet can say yes. */
export const canSayYes = Platform.OS !== 'web';

export const YES_STORAGE_FAILED =
  "AuthDeck couldn't use this device's secure storage, so nothing was changed. Unlock the device, close and reopen AuthDeck, then try again.";

/** A storage call whose native failure becomes a plain message; the raw text goes to the log only. */
async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    console.warn('yes storage:', err instanceof Error ? err.message : String(err));
    throw new Error(YES_STORAGE_FAILED, { cause: err });
  }
}

const tools: Tools = {
  app: 'AuthDeck',
  keep: {
    get: () => guarded(() => SecureStore.getItemAsync(NAME, STORE_OPTIONS)),
    set: (value) => guarded(() => SecureStore.setItemAsync(NAME, value, STORE_OPTIONS)),
  },
  make: () => {
    const secret = takeRandom((length) => Crypto.getRandomBytes(length), 32);
    return { secret: toBase64Url(secret), key: toBase64Url(ed25519.getPublicKey(secret)) };
  },
  sign: (text, secret) => toBase64Url(sign(utf8Encode(text), fromBase64Url(secret, "This device's key"))),
};

/** The accounts of this device, for the whole app. One of them, so that two screens never write at once. */
export const yesPhone = new YesPhone(tools);

/** What the page in Groundwork calls this device. */
export const thisPhone = (): string => Device.deviceName ?? Device.modelName ?? 'Phone';

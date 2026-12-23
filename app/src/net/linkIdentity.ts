/**
 * This install's static link key: the key every computer knows this device by. Made once, kept in
 * platform secure storage "when unlocked, this device only" (never in backups), and separate from
 * the vault's keys so pairing a computer never touches the vault.
 *
 * In the computer deck it is sealed by AuthDeck Agent's main process (safeStorage), the one secret
 * the deck hands out while locked, so keys keep working with the vault locked.
 *
 * In a plain browser there is no secure storage, so the key sits in the browser's local storage:
 * any script that runs on the app's origin, a browser extension with access to it, or anyone with
 * the browser profile can copy it and connect as this device. The pairing screen and the Computers
 * sheet say so (KEY_IN_BROWSER_NOTICE).
 */
import * as Crypto from 'expo-crypto';

import { generateLinkKey, linkKeyFromSecret, type LinkKeyPair } from '../link/keys';
import { device } from '../platform/device';
import { StorageRefusal } from '../platform/storageRefusal';
import { storageWordsFor } from '../platform/storageWords';
import { fromBase64Url, toBase64Url, type RandomBytes } from '../vault/bytes';

const LINK_KEY_NAME = 'authdeck_link_v1';

/** True where this device's link key sits in browser storage rather than secure storage. */
export const keyIsInBrowserStorage = device.runtime === 'browser';

export const KEY_IN_BROWSER_NOTICE =
  "This browser keeps this device's key in its site storage, where other code in the browser could reach it. The AuthDeck phone app keeps it in secure storage, which is safer.";

export const linkRandom: RandomBytes = (length) => Crypto.getRandomBytes(length);

const words = storageWordsFor(device.runtime);
export const LINK_KEY_READ_FAILED = `AuthDeck couldn't read this device's link key from ${words.store}, so it can't talk to your computer. ${words.reopen}`;
export const LINK_KEY_WRITE_FAILED = `AuthDeck couldn't save this device's link key to ${words.store}, so it can't pair yet. ${words.reopen}`;

/** A storage call whose native failure becomes a plain message; the raw text goes to the log only. */
async function guarded<T>(call: () => Promise<T>, message: string): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof StorageRefusal) throw err;
    console.warn('link key storage:', err instanceof Error ? err.message : String(err));
    throw new Error(message, { cause: err });
  }
}

/** Secure storage on a phone and in the deck; browser storage in a plain browser (device.ts). */
const storage = {
  read: () => guarded(() => device.secrets.getItem(LINK_KEY_NAME), LINK_KEY_READ_FAILED),
  write: (value: string) => guarded(() => device.secrets.setItem(LINK_KEY_NAME, value), LINK_KEY_WRITE_FAILED),
};

let loading: Promise<LinkKeyPair> | null = null;

async function loadOrCreate(): Promise<LinkKeyPair> {
  const stored = await storage.read();
  if (stored !== null) {
    try {
      return linkKeyFromSecret(fromBase64Url(stored, 'The link key'));
    } catch (err) {
      throw new Error("This device's link key in secure storage is damaged. Reinstall AuthDeck and pair your computers again.", { cause: err });
    }
  }
  const created = generateLinkKey(linkRandom);
  await storage.write(toBase64Url(created.secret));
  return created;
}

/**
 * Replaces this device's link key with a new one. The computer deck does this each time it pairs,
 * so a key copied from it before it was unpaired never works again.
 */
export async function renewDeviceLinkKey(): Promise<void> {
  const created = generateLinkKey(linkRandom);
  await storage.write(toBase64Url(created.secret));
  loading = Promise.resolve(created);
}

/** The device's link key, made on first use. Loaded once per app run. */
export function deviceLinkKey(): Promise<LinkKeyPair> {
  loading ??= loadOrCreate().catch((err: unknown) => {
    loading = null;
    throw err;
  });
  return loading;
}

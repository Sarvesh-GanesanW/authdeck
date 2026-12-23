import { isDeckSecretName, isLockedDeckSecret, MAX_DECK_SECRET_BYTES, UNLOCKED_DECK_SECRETS, type DeckSecretProtection } from '../../shared/deckBridge.ts';
import { DeckError, storageFailed } from './errors.ts';
import type { JsonDocument } from './deckRecord.ts';

/** The secrets document: expo-secure-store names to values, kept with a null prototype. */
export type SecretMap = Record<string, string>;

export function emptySecretMap(): SecretMap {
  return Object.create(null) as SecretMap;
}

function defineSecret(secrets: SecretMap, name: string, value: string): void {
  Object.defineProperty(secrets, name, { value, enumerable: true, writable: true, configurable: true });
}

export function cloneSecretMap(secrets: SecretMap): SecretMap {
  const copy = emptySecretMap();
  for (const [name, value] of Object.entries(secrets)) defineSecret(copy, name, value);
  return copy;
}

export function parseSecrets(value: unknown): SecretMap {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('The deck secrets file is not a set of names and values');
  const entries = Object.entries(value);
  if (!entries.every(([name, secret]) => isDeckSecretName(name) && typeof secret === 'string')) throw new Error('The deck secrets file holds a name or value it should not');
  const secrets = emptySecretMap();
  for (const [name, secret] of entries) defineSecret(secrets, name, secret as string);
  return secrets;
}

/** Synchronous lock generation snapshot (DeckLock) for guarding queued secret reads and writes. */
export interface SecretLockGuard {
  readonly lockGeneration: number;
  isLockedSince(generation: number): boolean;
}

export interface SecretStoreDeps {
  /** The secrets part of the deck's sealed record (DeckRecordFile.secrets). */
  file: JsonDocument<SecretMap>;
  protection: () => Promise<DeckSecretProtection>;
  /** True while app lock is on and no unlock has passed. */
  isLocked: () => Promise<boolean>;
  /** Optional synchronous lock guard so a relock while queued behind a seal still refuses the call. */
  lock?: SecretLockGuard;
}

/**
 * The deck's secure storage. Each call checks the name, the keyring (no keyring: only the link
 * key) and app lock (locked: only the link key), in that order, then reads or writes the one
 * sealed file. Values never appear in an error.
 */
export class DeckSecretStore {
  private readonly deps: SecretStoreDeps;

  constructor(deps: SecretStoreDeps) {
    this.deps = deps;
  }

  protection(): Promise<DeckSecretProtection> {
    return this.deps.protection();
  }

  async get(name: unknown): Promise<string | null> {
    const generation = this.deps.lock?.lockGeneration;
    const checked = await this.allowed(name);
    const lockedSecret = isLockedDeckSecret(checked);
    const checkStillUnlocked = () => this.ensureStillUnlocked(lockedSecret, generation);
    try {
      const secrets = await this.deps.file.read();
      checkStillUnlocked();
      if (lockedSecret && !this.deps.lock && (await this.deps.isLocked())) {
        throw new DeckError('locked', 'Unlock the deck first.');
      }
      return Object.hasOwn(secrets, checked) ? secrets[checked]! : null;
    } catch (err) {
      throw storageFailed('read the deck\'s keys', err);
    }
  }

  async set(name: unknown, value: unknown): Promise<void> {
    const generation = this.deps.lock?.lockGeneration;
    const checked = await this.allowed(name);
    if (typeof value !== 'string') throw new DeckError('bad-name', 'A secret must be text.');
    if (Buffer.byteLength(value, 'utf8') > MAX_DECK_SECRET_BYTES) throw new DeckError('too-large', `A secret can be at most ${MAX_DECK_SECRET_BYTES / 1024} KB.`);
    const checkStillUnlocked = () => this.ensureStillUnlocked(isLockedDeckSecret(checked), generation);
    try {
      await this.deps.file.update((secrets) => {
        checkStillUnlocked();
        defineSecret(secrets, checked, value);
      }, checkStillUnlocked);
    } catch (err) {
      throw storageFailed('save a key for the deck', err);
    }
  }

  async delete(name: unknown): Promise<void> {
    const generation = this.deps.lock?.lockGeneration;
    const checked = await this.allowed(name);
    const checkStillUnlocked = () => this.ensureStillUnlocked(isLockedDeckSecret(checked), generation);
    try {
      await this.deps.file.update((secrets) => {
        checkStillUnlocked();
        if (Object.hasOwn(secrets, checked)) delete secrets[checked];
      }, checkStillUnlocked);
    } catch (err) {
      throw storageFailed('delete a key of the deck', err);
    }
  }

  private ensureStillUnlocked(lockedSecret: boolean, generation: number | undefined): void {
    if (!lockedSecret || generation === undefined) return;
    if (this.deps.lock?.isLockedSince(generation)) throw new DeckError('locked', 'Unlock the deck first.');
  }

  private async allowed(name: unknown): Promise<string> {
    if (!isDeckSecretName(name)) throw new DeckError('bad-name', 'That is not a name the deck keeps secrets under.');
    if (UNLOCKED_DECK_SECRETS.includes(name)) return name;
    if ((await this.deps.protection()) === 'none') {
      throw new DeckError('no-keyring', 'This computer has no keyring for AuthDeck to keep keys in. Install and unlock GNOME Keyring or KWallet, then try again.');
    }
    if (isLockedDeckSecret(name) && (await this.deps.isLocked())) throw new DeckError('locked', 'Unlock the deck first.');
    return name;
  }
}

import { isDeckSecretName, isLockedDeckSecret, MAX_DECK_SECRET_BYTES, UNLOCKED_DECK_SECRETS, type DeckSecretProtection } from '../../shared/deckBridge.ts';
import { DeckError, storageFailed } from './errors.ts';
import type { JsonDocument } from './deckRecord.ts';

/** The secrets document: expo-secure-store names to values. */
export type SecretMap = Record<string, string>;

export function parseSecrets(value: unknown): SecretMap {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('The deck secrets file is not a set of names and values');
  const entries = Object.entries(value);
  if (!entries.every(([name, secret]) => isDeckSecretName(name) && typeof secret === 'string')) throw new Error('The deck secrets file holds a name or value it should not');
  return Object.fromEntries(entries);
}

export interface SecretStoreDeps {
  /** The secrets part of the deck's sealed record (DeckRecordFile.secrets). */
  file: JsonDocument<SecretMap>;
  protection: () => Promise<DeckSecretProtection>;
  /** True while app lock is on and no unlock has passed. */
  isLocked: () => Promise<boolean>;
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
    const checked = await this.allowed(name);
    try {
      return (await this.deps.file.read())[checked] ?? null;
    } catch (err) {
      throw storageFailed('read the deck\'s keys', err);
    }
  }

  async set(name: unknown, value: unknown): Promise<void> {
    const checked = await this.allowed(name);
    if (typeof value !== 'string') throw new DeckError('bad-name', 'A secret must be text.');
    if (Buffer.byteLength(value, 'utf8') > MAX_DECK_SECRET_BYTES) throw new DeckError('too-large', `A secret can be at most ${MAX_DECK_SECRET_BYTES / 1024} KB.`);
    try {
      await this.deps.file.update((secrets) => {
        secrets[checked] = value;
      });
    } catch (err) {
      throw storageFailed('save a key for the deck', err);
    }
  }

  async delete(name: unknown): Promise<void> {
    const checked = await this.allowed(name);
    try {
      await this.deps.file.update((secrets) => {
        delete secrets[checked];
      });
    } catch (err) {
      throw storageFailed('delete a key of the deck', err);
    }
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

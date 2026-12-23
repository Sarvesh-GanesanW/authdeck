import type { DeckPlatform, DeckSecretProtection } from '../../shared/deckBridge.ts';

/** What Electron's safeStorage says about this computer. */
export interface KeyStoreFacts {
  platform: DeckPlatform;
  /** safeStorage.isAsyncEncryptionAvailable(). */
  available: boolean;
  /** safeStorage.getSelectedStorageBackend(); meaningful on Linux only. */
  linuxBackend: string;
}

/**
 * How secrets are sealed here. Linux's `basic_text` seals with a key built into Chromium, and an
 * `unknown` backend can't be trusted to be better, so both count as no keyring at all.
 */
export function secretProtection(facts: KeyStoreFacts): DeckSecretProtection {
  if (!facts.available) return 'none';
  switch (facts.platform) {
    case 'macos':
      return 'keychain';
    case 'windows':
      return 'dpapi';
    case 'linux':
      if (facts.linuxBackend === 'gnome_libsecret') return 'secret-service';
      if (facts.linuxBackend.startsWith('kwallet')) return 'kwallet';
      return 'none';
  }
}

/**
 * Caches a working secret protection once known and coalesces concurrent checks. Rejections and
 * `'none'` are never cached, so unlocking GNOME Keyring or KWallet after sign-in works without
 * restarting AuthDeck Agent.
 */
export function cachedProtection(probe: () => Promise<DeckSecretProtection>): () => Promise<DeckSecretProtection> {
  let pending: Promise<DeckSecretProtection> | null = null;
  let resolved: DeckSecretProtection | null = null;
  return () => {
    if (resolved !== null) return Promise.resolve(resolved);
    if (pending !== null) return pending;
    const current = probe().then(
      (result) => {
        if (pending === current) pending = null;
        if (result !== 'none') resolved = result;
        return result;
      },
      (err: unknown) => {
        if (pending === current) pending = null;
        throw err;
      },
    );
    pending = current;
    return current;
  };
}

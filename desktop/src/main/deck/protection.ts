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

import { create } from 'zustand';

import { onVaultLocked } from './vaultLocked';

/** Which authenticator surface is open. AuthHost renders it; anything can open one. */
export type AuthSurface = 'vault' | 'add-account' | 'intro' | 'recovery-setup' | 'restore' | 'join';

interface AuthUiState {
  surface: AuthSurface | null;
  /**
   * The vault screen, when a sheet was opened from it: closing the sheet goes back there rather
   * than to the deck (AuthHost shows one surface at a time).
   */
  returnTo: 'vault' | null;
  open(surface: AuthSurface): void;
  close(): void;
  /** Closes the open surface if it shows or takes a secret (SECRET_SURFACES). */
  closeSecretSurface(): void;
}

/**
 * Surfaces that show or take a secret: the recovery phrase (the intro goes on to it after making a
 * vault), typed phrase words, a setup key.
 */
const SECRET_SURFACES: ReadonlySet<AuthSurface> = new Set(['intro', 'recovery-setup', 'restore', 'add-account']);

export const useAuthUi = create<AuthUiState>()((set) => ({
  surface: null,
  returnTo: null,
  open: (surface) =>
    set((s) => ({ surface, returnTo: surface !== 'vault' && (s.surface === 'vault' || (s.surface !== null && s.returnTo === 'vault')) ? 'vault' : null })),
  close: () => set((s) => ({ surface: s.surface !== 'vault' ? s.returnTo : null, returnTo: null })),
  closeSecretSurface: () => set((s) => (s.surface !== null && SECRET_SURFACES.has(s.surface) ? { surface: s.returnTo, returnTo: null } : s)),
}));

onVaultLocked(() => useAuthUi.getState().closeSecretSurface());

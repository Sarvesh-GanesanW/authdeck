import { create } from 'zustand';

import { vaultActions } from './useVault';
import { onVaultLocked } from './vaultLocked';

/** Which authenticator surface is open. AuthHost renders it; anything can open one. */
export type AuthSurface = 'vault' | 'add-account' | 'intro' | 'recovery-setup' | 'restore' | 'join';

/**
 * The recovery phrase on screen (VaultIntro, RecoverySetup): its flow, and its words, which are
 * null while the vault is locked (the screen covers them until an unlock brings them back).
 */
export interface ShownPhrase {
  flow: string;
  words: string[] | null;
}

interface AuthUiState {
  surface: AuthSurface | null;
  /**
   * The vault screen, when a sheet was opened from it: closing the sheet goes back there rather
   * than to the deck.
   */
  returnTo: 'vault' | null;
  phrase: ShownPhrase | null;
  open(surface: AuthSurface): void;
  close(): void;
  /** Closes the open surface if it shows or takes a secret (SECRET_SURFACES). */
  closeSecretSurface(): void;
  /** Shows the phrase of the new recovery flow `flow` on the open phrase surface; ends the flow if none is open. */
  showPhrase(flow: string): void;
  /** Reads the covered phrase's words again: they stay covered while the vault is locked. */
  revealPhrase(): void;
}

/**
 * Surfaces that show or take a secret: the recovery phrase (the intro goes on to it after making a
 * vault), typed phrase words, a setup key.
 */
const SECRET_SURFACES: ReadonlySet<AuthSurface> = new Set(['intro', 'recovery-setup', 'restore', 'add-account']);
/** Surfaces that show a new recovery phrase: a lock covers it rather than closing them. */
const PHRASE_SURFACES: ReadonlySet<AuthSurface> = new Set(['intro', 'recovery-setup']);

/** Whether the vault screen is there: on top, or under a sheet that was opened from it. */
export const vaultIsOpen = (s: Pick<AuthUiState, 'surface' | 'returnTo'>): boolean => s.surface === 'vault' || s.returnTo === 'vault';

/** The phrase leaves the screen: its flow ends, dropping what it holds in memory and never stored. */
function endShownPhrase(): void {
  const shown = useAuthUi.getState().phrase;
  if (shown) vaultActions.endRecoveryFlow(shown.flow);
}

export const useAuthUi = create<AuthUiState>()((set, get) => ({
  surface: null,
  returnTo: null,
  phrase: null,
  open: (surface) => {
    if (surface !== get().surface) endShownPhrase();
    set((s) => ({
      surface,
      returnTo: surface !== 'vault' && (s.surface === 'vault' || (s.surface !== null && s.returnTo === 'vault')) ? 'vault' : null,
      phrase: surface === s.surface ? s.phrase : null,
    }));
  },
  close: () => {
    endShownPhrase();
    set((s) => ({ surface: s.surface !== 'vault' ? s.returnTo : null, returnTo: null, phrase: null }));
  },
  closeSecretSurface: () => {
    const { surface } = get();
    if (surface === null || !SECRET_SURFACES.has(surface)) return;
    endShownPhrase();
    set((s) => ({ surface: s.returnTo, returnTo: null, phrase: null }));
  },
  showPhrase: (flow) => {
    const { surface } = get();
    // The sheet closed while the phrase was being made: nothing shows it, so its flow ends.
    if (surface === null || !PHRASE_SURFACES.has(surface)) return vaultActions.endRecoveryFlow(flow);
    endShownPhrase();
    set({ phrase: { flow, words: vaultActions.recoveryPhrase(flow) } });
  },
  revealPhrase: () => {
    const shown = get().phrase;
    if (!shown || shown.words) return;
    set({ phrase: { flow: shown.flow, words: vaultActions.recoveryPhrase(shown.flow) } });
  },
}));

/**
 * The vault locked. A phrase on screen is covered, not thrown away: a new user who leaves the app
 * to save it, or takes a while writing it down, must not come back to a vault with no phrase. The
 * intro stays open too (making a vault may still be under way). Every other secret surface closes.
 */
function onLock(): void {
  const { surface, phrase, closeSecretSurface } = useAuthUi.getState();
  if (surface === 'intro' || (surface === 'recovery-setup' && phrase)) {
    if (phrase) useAuthUi.setState({ phrase: { flow: phrase.flow, words: null } });
    return;
  }
  closeSecretSurface();
}

onVaultLocked(onLock);

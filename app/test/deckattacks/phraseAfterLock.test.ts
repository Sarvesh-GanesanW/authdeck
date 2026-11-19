// Security review of the computer deck (branch computer-deck): the deck's auto-lock (5 minutes
// without use, 1 minute hidden, at once when the computer locks or sleeps) locks the vault, but a
// recovery phrase on screen stays on screen. RecoverySetup keeps the 12 words in component state
// and nothing closes the surface when the vault locks (AuthHost renders whatever useAuthUi names).
//
// Attack: the person makes a vault in the deck, the phrase is up, and they step away or close the
// deck window. A minute later the deck "locks". Someone who opens the deck from the tray (or sits
// at the computer after the screen lock is undone) still reads the 12 words, restores the vault on
// their own phone, and takes every 2FA code (removing the deck from the vault).
//
// Expected: locking the vault closes a surface that shows a secret. Fails while it stays open.
import '../native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('computer deck review: the recovery phrase after an auto-lock', () => {
  it('closes the recovery phrase screen when the vault locks', async () => {
    const { useAuthUi } = await import('../../src/auth/ui');
    const { engineActions } = await import('../../src/auth/engine/engine');
    useAuthUi.getState().open('recovery-setup');
    // What the deck's auto-lock calls (DeckHost.tsx useDeckAutoLock -> engineActions.lock()).
    engineActions.lock();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.notEqual(useAuthUi.getState().surface, 'recovery-setup', 'The vault locked but the recovery phrase screen is still open.');
  });
});

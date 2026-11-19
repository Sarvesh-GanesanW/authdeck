/**
 * Tells the screens that the vault locked, so no secret stays on screen for whoever comes to the
 * device next: a new recovery phrase is covered until an unlock (ui.ts), and every other surface
 * showing a secret (typed phrase words, a setup key being entered, an env value) closes. The
 * engine announces; the stores that own those surfaces listen. Kept apart from both so neither
 * imports the other.
 */

type VaultLockedListener = () => void;

const listeners = new Set<VaultLockedListener>();

/** Calls `listener` each time the vault locks; returns the function that stops it. */
export function onVaultLocked(listener: VaultLockedListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function announceVaultLocked(): void {
  for (const listener of listeners) listener();
}

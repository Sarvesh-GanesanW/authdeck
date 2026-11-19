/**
 * Tells the screens that the vault locked, so every surface showing a secret (the recovery
 * phrase, typed phrase words, a setup key being entered, an env value) closes with it. An
 * auto-lock must not leave a secret on screen for whoever comes to the device next. The engine
 * announces; the stores that own those surfaces listen. Kept apart from both so neither imports
 * the other.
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

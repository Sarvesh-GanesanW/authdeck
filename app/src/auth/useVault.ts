/**
 * The one hook screens use for the authenticator. On a phone or tablet, and in the computer deck,
 * it is the vault engine (./engine). In a plain browser, where there is no secure storage, it is
 * always the sample vault from ./mock, so screens can be built and screenshotted there (add
 * ?mockVault=1 to the URL by habit; a plain browser is mock either way).
 */
import { useEffect, useState } from 'react';

import { device } from '../platform/device';

import type { CodeView, VaultActions, VaultApi } from './contract';
import { engineActions } from './engine/engine';
import { type EngineView, useEngineVault } from './engine/store';
import { applyWebScenario, mockActions, useMockVault } from './mock';

/** True when useVault serves the sample vault instead of the real one. */
export const isMockVault = device.runtime === 'browser';
// Only there: on a device or in the computer deck nothing in an address may choose what the vault shows or turns on.
if (isMockVault) applyWebScenario();

const useSnapshot = (isMockVault ? useMockVault : useEngineVault) as typeof useEngineVault;
/** The vault's actions, for code outside components (the authenticator's surface store). */
export const vaultActions: VaultActions = isMockVault ? mockActions : engineActions;

export function useVault(): VaultApi {
  const state = useSnapshot();
  return { ...state, ...vaultActions };
}

/**
 * One part of the vault, for what shows only that part. The vault is published anew after every sync and
 * every change of the connection; whoever follows all of it is drawn again each time.
 */
export function useVaultPart<T>(pick: (vault: EngineView) => T): T {
  return useSnapshot(pick);
}

/** The vault as it is this moment, with its actions, for what a press starts. */
export function vaultNow(): VaultApi {
  return { ...useSnapshot.getState(), ...vaultActions };
}

/** A code that re-renders each second while the vault is open. */
export function useCode(accountId: string): CodeView | null {
  const vault = useVault();
  const [at, setAt] = useState(() => Date.now());
  useEffect(() => {
    if (vault.status !== 'open') return;
    const timer = setInterval(() => setAt(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [vault.status]);
  return vault.code(accountId, at);
}

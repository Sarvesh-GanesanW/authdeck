/**
 * Mounts the authenticator: starts the vault engine, renders the surface useAuthUi names, and
 * shows the approval dialog whenever another device asks to join. Env sets' request and join
 * sheets (EnvHostSheets) go above all of it, so they appear at once over any screen, locked or not.
 */
import { useEffect, useState, type ComponentType } from 'react';

import type { SurfaceProps } from './contract';
import { startVaultEngine } from './engine/engine';
import { SurfaceVisibleContext } from './surfaceVisibility';
import { useAuthUi, vaultIsOpen, type AuthSurface } from './ui';
import { isMockVault, useVaultPart, vaultActions } from './useVault';
import { vaultFeatures } from '../vault/features';
import { ApproveDialog } from '../screens/authflows/ApproveDialog';
import { JoinFlow } from '../screens/authflows/JoinFlow';
import { RecoverySetup } from '../screens/authflows/RecoverySetup';
import { RestoreFlow } from '../screens/authflows/RestoreFlow';
import { VaultIntro } from '../screens/authflows/VaultIntro';
import { EnvHostSheets } from '../screens/env/EnvHostSheets';
import { AddAccountSheet } from '../screens/vault/AddAccountSheet';
import { VaultScreen } from '../screens/vault/VaultScreen';
import { Page } from '../ui/Page';

type SheetSurface = Exclude<AuthSurface, 'vault'>;

const SHEETS: Record<SheetSurface, ComponentType<SurfaceProps>> = {
  'add-account': AddAccountSheet,
  intro: VaultIntro,
  'recovery-setup': RecoverySetup,
  restore: RestoreFlow,
  join: JoinFlow,
};

/** A closed sheet stays for its way out (timings.leave, 160 ms, or the finger that threw it). */
const CLOSE_MS = 240;

export function AuthHost() {
  const surface = useAuthUi((s) => s.surface);
  const vaultOpen = useAuthUi(vaultIsOpen);
  const close = useAuthUi((s) => s.close);
  const incoming = useVaultPart((v) => v.incoming);

  useEffect(() => (isMockVault ? undefined : startVaultEngine()), []);

  // Joining is multi-device (0.4): without it, the join surface never shows.
  const sheet = surface === 'vault' || (surface === 'join' && !vaultFeatures.multiDevice) ? null : surface;
  // The sheets on screen: the open one, and one still sliding closed, also while the next comes.
  const [shown, setShown] = useState<SheetSurface[]>([]);
  if (sheet && !shown.includes(sheet)) setShown([...shown, sheet]);
  useEffect(() => {
    if (!shown.some((s) => s !== sheet)) return;
    const timer = setTimeout(() => setShown((all) => all.filter((s) => s === sheet)), CLOSE_MS);
    return () => clearTimeout(timer);
  }, [shown, sheet]);

  const request = incoming[0];
  return (
    <>
      {/* It stays under a sheet that was opened from it. */}
      <Page open={vaultOpen} onClose={close}>
        <VaultScreen onClose={close} />
      </Page>
      {shown.map((name) => {
        const Sheet = SHEETS[name];
        return (
          <SurfaceVisibleContext.Provider key={name} value={name === sheet}>
            <Sheet onClose={close} />
          </SurfaceVisibleContext.Provider>
        );
      })}
      {request && vaultFeatures.multiDevice ? <ApproveDialog key={request.id} request={request} onClose={() => void vaultActions.denyJoin(request.id)} /> : null}
      <EnvHostSheets />
    </>
  );
}

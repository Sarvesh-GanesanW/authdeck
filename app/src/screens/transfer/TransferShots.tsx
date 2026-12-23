/**
 * Screenshot states for the transfer screens (transfer/shots.ts). In the screenshot build the page
 * reads `?shot=<name>&cw=<colourway>` and draws that state with a sample computer that looks
 * connected; nothing connects anywhere. Release builds never mount this.
 */
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { useLive } from '../../state/live';
import { useStore } from '../../state/store';
import { starterDeck } from '../../state/templates';
import type { ColorwayId } from '../../theme/colorways';
import { transfers } from '../../transfer/app';
import { SHOT_SHARED } from '../../transfer/shots';
import { failureWords } from '../../transfer/words';
import { ComputerSheet } from '../settings/ComputerSheet';
import { useTransferUi } from './parts';

export type TransferShot = 'deck' | 'computer' | 'transfers' | 'transfers-offers' | 'transfers-empty' | 'incoming-one' | 'incoming-many' | 'share' | 'share-offline';

const MAC = {
  agentId: 'shot-mac',
  name: 'Ada’s MacBook Pro',
  platform: 'macos' as const,
  hosts: ['192.168.1.20'],
  port: 47474,
  // RFC 7748's sample X25519 public key: a real key, so the sheet shows its key words.
  linkKey: 'hSDwCYkwp1R0i33ctD73Wg2_Og0mOBr066SpjqqbTmo',
  pairedAt: 0,
};

const OFFERS = [
  { offerId: 'e5'.repeat(16), name: 'Screen Recording 2026-11-19 at 10.42.13.mov', size: 812_000_000 },
  { offerId: 'f6'.repeat(16), name: 'invoice-0193.pdf', size: 184_000 },
  { offerId: '07'.repeat(16), name: 'build-arm64.apk', size: 96_400_000 },
];

function readShot(): { shot: TransferShot; colorway: ColorwayId } {
  const params = Platform.OS === 'web' ? new URLSearchParams(globalThis.location?.search ?? '') : new URLSearchParams();
  return { shot: (params.get('shot') as TransferShot | null) ?? 'transfers', colorway: (params.get('cw') as ColorwayId | null) ?? 'graphite' };
}

async function apply(shot: TransferShot): Promise<void> {
  const controller = transfers;
  if (!controller) return;
  await controller.start();
  const online = shot !== 'share-offline';
  useLive.setState({
    status: online ? 'online' : 'offline',
    host: MAC.hosts[0],
    agent: { agentId: MAC.agentId, name: MAC.name, platform: 'macos', version: '0.5.0', protocol: 2, features: ['env-sets', 'file-transfer'] },
  });
  // The samples belong to the sample computer, and the running one moves at a steady speed.
  controller.store.setState({
    rows: controller.view().rows.map((row) => ({
      ...row,
      agentId: MAC.agentId,
      bytesPerSecond: row.state === 'running' ? 38_600_000 : 0,
      failure: row.state === 'failed' ? failureWords('unreachable', row.direction, MAC.name) : undefined,
    })),
  });
  if (shot === 'transfers-empty') controller.store.setState({ rows: [] });
  if (shot === 'incoming-one') await controller.offered(OFFERS[0]!);
  if (shot === 'incoming-many' || shot === 'transfers-offers') for (const offer of OFFERS) await controller.offered(offer);
  if (shot === 'transfers-offers') controller.store.setState({ incoming: controller.view().incoming.slice(0, 2) });
  if (shot === 'share' || shot === 'share-offline') {
    SHOT_SHARED.push(...SHOT_SHARED_ITEMS);
    await controller.takeShared();
  }
  if (shot.startsWith('transfers')) useTransferUi.getState().openList();
}

const SHOT_SHARED_ITEMS = [
  { uri: 'content://shot/1', name: 'PXL_20261119_081544123.jpg', size: 4_820_000, mimeType: 'image/jpeg' },
  { uri: 'content://shot/2', name: 'PXL_20261119_081602877.mp4', size: 214_000_000, mimeType: 'video/mp4' },
];

export function TransferShots() {
  const [{ shot, colorway }] = useState(readShot);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const store = useStore.getState();
    store.setSettings({ colorway, keySounds: false });
    store.addComputer(MAC, starterDeck('macos', []));
    store.setActive(MAC.agentId);
    apply(shot).then(() => setReady(true), (err: unknown) => console.warn('Transfer shot:', err));
  }, [shot, colorway]);
  return ready && shot === 'computer' ? <ComputerSheet visible onClose={() => undefined} /> : null;
}

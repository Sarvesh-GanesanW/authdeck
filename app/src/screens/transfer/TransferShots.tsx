/**
 * The states of the transfer screens for the look build (transfer/shots.ts). The page reads
 * `?shot=<name>&cw=<colourway>` and draws that state with a sample computer that looks connected;
 * nothing connects anywhere. Only debug builds load this file.
 */
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { useLive } from '../../state/live';
import { useStore } from '../../state/store';
import { starterDeck } from '../../state/templates';
import type { ColorwayId } from '../../theme/colorways';
import { picking, transfers } from '../../transfer/app';
import { MANY_FILES, SAMPLE_RECORDS, type SampleDrive, type SampleRecord } from '../../transfer/samples';
import { failureWords, noRoomOnPhone } from '../../transfer/words';
import { ComputerSheet } from '../settings/ComputerSheet';
import { useTransferUi } from './parts';

export type TransferShot =
  | 'deck'
  | 'computer'
  | 'computer-copying'
  | 'transfers'
  | 'transfers-offers'
  | 'transfers-many'
  | 'transfers-stopped'
  | 'transfers-empty'
  | 'incoming-one'
  | 'incoming-many'
  | 'share'
  | 'share-offline'
  | 'share-old-agent'
  | 'share-no-computer';

const COMPUTER = {
  agentId: 'shot-computer',
  name: 'Workbench',
  platform: 'macos' as const,
  hosts: ['192.0.2.20'],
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

const SHARED = [
  { uri: 'content://shot/1', name: 'PXL_20261119_081544123.jpg', size: 4_820_000, mimeType: 'image/jpeg' },
  { uri: 'content://shot/2', name: 'PXL_20261119_081602877.mp4', size: 214_000_000, mimeType: 'video/mp4' },
];

const drive = (globalThis as unknown as { lookTransfers: SampleDrive }).lookTransfers;

function readShot(): { shot: TransferShot; colorway: ColorwayId } {
  const params = Platform.OS === 'web' ? new URLSearchParams(globalThis.location?.search ?? '') : new URLSearchParams();
  return { shot: (params.get('shot') as TransferShot | null) ?? 'transfers', colorway: (params.get('cw') as ColorwayId | null) ?? 'graphite' };
}

const offer = (one: (typeof OFFERS)[number]) => {
  drive.emit('offer', one);
  return transfers!.offered(one);
};

/** The samples belong to the sample computer, and say what native would have said about each. */
function dressRows(): void {
  const store = transfers!.store;
  store.setState({
    rows: transfers!.view().rows.map((row) => {
      const sample = SAMPLE_RECORDS.find((r) => r.transferId === row.transferId);
      if (!sample) return row;
      const full = sample.error === 'insufficient_space' ? noRoomOnPhone(row.name, row.size - row.bytesDone) : null;
      return {
        ...row,
        agentId: COMPUTER.agentId,
        bytesPerSecond: sample.bytesPerSecond ?? 0,
        pauseReason: sample.pauseReason,
        savedName: sample.savedName,
        failure: full ? { message: `${full.title}. ${full.detail}`, canRetry: true } : sample.error ? failureWords(sample.error, row.direction, COMPUTER.name) : undefined,
      };
    }),
  });
}

async function apply(shot: TransferShot): Promise<void> {
  const controller = transfers;
  if (!controller) return;
  // The app has started it already, before there was anything to list.
  await controller.start();
  controller.stop();
  drive.busy = shot === 'transfers';
  const stopped = SAMPLE_RECORDS.filter((record) => record.state === 'failed' && record.error !== 'unreachable');
  const records: Partial<Record<TransferShot, SampleRecord[]>> = { transfers: SAMPLE_RECORDS, deck: SAMPLE_RECORDS, 'transfers-offers': SAMPLE_RECORDS.slice(0, 1), 'transfers-stopped': stopped };
  drive.records = [...(records[shot] ?? [])];
  await controller.start();
  dressRows();

  if (shot !== 'share-no-computer') {
    useLive.setState({
      status: shot === 'share-offline' ? 'offline' : 'online',
      host: COMPUTER.hosts[0],
      agent: { agentId: COMPUTER.agentId, name: COMPUTER.name, platform: 'macos', version: '0.6.0', protocol: 2, features: shot === 'share-old-agent' ? ['env-sets'] : ['env-sets', 'file-transfer'] },
    });
  }
  // A picker whose photos take for ever to copy.
  if (shot === 'computer-copying') void picking.choose(() => new Promise(() => undefined));
  if (shot === 'incoming-one') await offer(OFFERS[0]!);
  if (shot === 'incoming-many') for (const one of OFFERS) await offer(one);
  if (shot === 'transfers-offers') {
    useTransferUi.getState().openList();
    for (const one of OFFERS.slice(0, 2)) await offer(one);
  }
  const many = MANY_FILES.map((file, i) => ({ ...file, uri: `content://many/${i}` }));
  if (shot === 'transfers-many') await controller.send(many);
  if (shot === 'transfers-stopped') {
    drive.full = true;
    await controller.send(many.slice(0, 3));
  }
  if (shot.startsWith('share')) {
    drive.shared.push(...SHARED);
    await controller.takeShared();
  }
  if (shot.startsWith('transfers')) useTransferUi.getState().openList();
}

export function TransferShots() {
  const [{ shot, colorway }] = useState(readShot);
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const store = useStore.getState();
    store.setSettings({ colorway, keySounds: false });
    if (shot !== 'share-no-computer') {
      store.addComputer(COMPUTER, starterDeck('macos', []));
      store.setActive(COMPUTER.agentId);
    }
    apply(shot).then(() => setReady(true), (err: unknown) => console.error('Transfer shot:', err));
  }, [shot, colorway]);
  return ready && shot.startsWith('computer') ? <ComputerSheet visible={open} onClose={() => setOpen(false)} /> : null;
}

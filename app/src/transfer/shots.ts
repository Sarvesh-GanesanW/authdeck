/**
 * The screenshot switch: a debug build (a dev web export too) started with
 * EXPO_PUBLIC_AUTHDECK_TRANSFER_SHOTS=1 runs file transfer on a stand-in native module with sample
 * transfers, so every transfer screen can be drawn and checked headless. Release builds never read
 * the switch.
 */
import type { AuthdeckTransferNative, SharedItem, TransferRecord } from '../../modules/authdeck-transfer';

function isDevBuild(): boolean {
  return typeof __DEV__ !== 'undefined' && __DEV__ === true;
}

// Expo inlines EXPO_PUBLIC_* only where they are written out in full like this.
export const TRANSFER_SHOTS = isDevBuild() && process.env.EXPO_PUBLIC_AUTHDECK_TRANSFER_SHOTS === '1';

const MB = 1000 * 1000;
const NOW = Date.UTC(2026, 10, 19, 10, 0, 0);

/** Sample transfers, one per state the list draws. Ids are 32 hex characters like the agent's. */
export const SHOT_RECORDS: TransferRecord[] = [
  { transferId: 'a1'.repeat(16), direction: 'upload', name: 'IMG_4031.MOV', size: 1840 * MB, bytesDone: 1131 * MB, state: 'running', host: '192.168.1.20', port: 47475, updatedAt: NOW },
  { transferId: 'b2'.repeat(16), direction: 'download', name: 'quarterly-report-final-v3 (signed).pdf', size: 42 * MB, bytesDone: 13 * MB, state: 'paused', host: '192.168.1.20', port: 47475, updatedAt: NOW - 1000 },
  { transferId: 'c3'.repeat(16), direction: 'download', name: 'design-assets.zip', size: 318 * MB, bytesDone: 318 * MB, state: 'done', host: '192.168.1.20', port: 47475, updatedAt: NOW - 2000, savedUri: 'content://media/external/downloads/1042' },
  { transferId: 'd4'.repeat(16), direction: 'upload', name: 'PXL_20261118_183210.jpg', size: 6 * MB, bytesDone: 2 * MB, state: 'failed', host: '192.168.1.20', port: 47475, updatedAt: NOW - 3000, error: 'unreachable' },
];

/** Files the screenshot build pretends another app shared; read by the next takeSharedItems. */
export const SHOT_SHARED: SharedItem[] = [];

/** A native module that keeps the sample transfers and does nothing else. */
export function shotTransferModule(): AuthdeckTransferNative {
  const done = async () => undefined;
  return {
    startUpload: done,
    startDownload: done,
    provideToken: done,
    pause: done,
    resume: done,
    cancel: done,
    forget: done,
    listTransfers: async () => SHOT_RECORDS.map((record) => ({ ...record })),
    takeSharedItems: async () => SHOT_SHARED.splice(0),
    dismissShared: done,
    addListener: () => ({ remove: () => undefined }),
  };
}

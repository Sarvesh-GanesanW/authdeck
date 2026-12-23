/**
 * Made-up transfers for the look build (./shots.ts): a native module and a computer that keep their
 * records in memory and answer the person's buttons as the real ones do. tools/try-look.mjs moves
 * them along through `window.lookTransfers`. Only debug builds load this file.
 */
import type { AuthdeckTransferNative, PausedEvent, SharedItem, TransferRecord } from '../../modules/authdeck-transfer';
import type { FileMethod, FileMethods } from '../protocol';
import type { FileLink } from './controller';

const MB = 1000 * 1000;
const NOW = Date.UTC(2026, 10, 19, 10, 0, 0);

export interface SampleRecord extends TransferRecord {
  pauseReason?: PausedEvent['reason'];
  bytesPerSecond?: number;
  savedName?: string;
}

const id = (n: number) => n.toString(16).padStart(2, '0').repeat(16);
let made = 0;
const record = (patch: Pick<SampleRecord, 'name' | 'size' | 'state' | 'direction'> & Partial<SampleRecord>): SampleRecord => {
  made++;
  return { transferId: id(made), bytesDone: patch.state === 'done' ? patch.size : 0, host: '192.0.2.20', port: 47475, updatedAt: NOW - made * 1000, ...patch };
};

/** One transfer in each state a row can be in. */
export const SAMPLE_RECORDS: SampleRecord[] = [
  record({ direction: 'upload', name: 'IMG_4031.MOV', size: 1840 * MB, bytesDone: 1131 * MB, state: 'running', bytesPerSecond: 38.6 * MB }),
  record({ direction: 'download', name: 'build-arm64.apk', size: 96.4 * MB, bytesDone: 0.4 * MB, state: 'running' }),
  record({ direction: 'upload', name: 'field-notes.md', size: 18_400, state: 'waiting-token' }),
  record({ direction: 'download', name: 'quarterly-report-final-v3 (signed).pdf', size: 42 * MB, bytesDone: 13 * MB, state: 'paused', pauseReason: 'person' }),
  record({ direction: 'upload', name: 'PXL_20261118_183210.jpg', size: 6 * MB, bytesDone: 2 * MB, state: 'paused', pauseReason: 'network' }),
  record({ direction: 'download', name: 'lecture-07.mp4', size: 2_310 * MB, bytesDone: 904 * MB, state: 'paused', pauseReason: 'background-limit' }),
  record({ direction: 'download', name: 'design-assets.zip', size: 318 * MB, state: 'done', savedUri: 'content://media/external/downloads/1042', savedName: 'design-assets (1).zip' }),
  record({ direction: 'upload', name: 'invoice-0193.pdf', size: 184_000, state: 'done' }),
  record({ direction: 'upload', name: 'PXL_20261118_183544.jpg', size: 6 * MB, bytesDone: 2 * MB, state: 'failed', error: 'unreachable' }),
  record({ direction: 'upload', name: 'backup-2026-11.tar.zst', size: 4_100 * MB, state: 'failed', error: 'not_allowed' }),
  record({ direction: 'download', name: 'dataset-full.parquet', size: 48_000 * MB, bytesDone: 9_200 * MB, state: 'failed', error: 'insufficient_space' }),
  record({ direction: 'download', name: 'old-logo.svg', size: 12_300, state: 'cancelled' }),
  record({
    direction: 'download',
    name: 'Meeting recording, all hands with questions from every office and the long discussion afterwards, 2026-11-19, final cut (2).mov',
    size: 812 * MB,
    state: 'done',
    savedUri: 'content://media/external/downloads/1043',
  }),
];

/** Many files at once: more than fit on a screen, most of them waiting for their turn. */
export const MANY_FILES = Array.from({ length: 24 }, (_, i) => ({ name: `PXL_202611${String(i + 1).padStart(2, '0')}_0815${String(i).padStart(2, '0')}.jpg`, size: (3 + (i % 5)) * MB }));

type Listener = (event: never) => void;

export interface SampleTransfers {
  native: AuthdeckTransferNative;
  link: FileLink;
  drive: SampleDrive;
}

/** What the look does from outside. */
export interface SampleDrive {
  records: SampleRecord[];
  shared: SharedItem[];
  /** The computer has no room for the next files. */
  full: boolean;
  /** The next download doesn't fit on the phone. */
  phoneFull: boolean;
  /** The computer gives no go-ahead for now, so what waits for it keeps waiting. */
  busy: boolean;
  /** What the app asked of the native module and the computer, in order. */
  asked: string[];
  emit(event: string, payload: unknown): void;
}

export function sampleTransfers(): SampleTransfers {
  const listeners = new Map<string, Set<Listener>>();
  const drive: SampleDrive = {
    records: [],
    shared: [],
    full: false,
    phoneFull: false,
    busy: false,
    asked: [],
    emit(event, payload) {
      listeners.get(event)?.forEach((listener) => (listener as (e: unknown) => void)(payload));
    },
  };
  (globalThis as { lookTransfers?: SampleDrive }).lookTransfers = drive;

  const say = (what: string) => void drive.asked.push(what);
  /** Native tells what came of a call a moment after it answered. */
  const later = (event: string, payload: unknown) => void setTimeout(() => drive.emit(event, payload), 60);

  const native: AuthdeckTransferNative = {
    startUpload: async (start) => say(`upload ${start.name}`),
    startDownload: async (start) => {
      say(`download ${start.name}`);
      if (drive.phoneFull) throw Object.assign(new Error('No room.'), { code: 'insufficient_space' });
    },
    provideToken: async (transferId) => say(`token ${transferId}`),
    pause: async (transferId) => {
      say(`pause ${transferId}`);
      later('onPaused', { transferId, reason: 'person' });
    },
    resume: async (transferId) => say(`resume ${transferId}`),
    cancel: async (transferId) => {
      say(`cancel ${transferId}`);
      later('onCancelled', { transferId });
    },
    forget: async (transferId) => say(`forget ${transferId}`),
    listTransfers: async () => drive.records.map((r) => ({ ...r })),
    takeSharedItems: async () => drive.shared.splice(0),
    dismissShared: async (uris) => say(`dismiss ${uris.length}`),
    addListener: (event, listener) => {
      const all = listeners.get(event) ?? new Set<Listener>();
      listeners.set(event, all.add(listener as Listener));
      return { remove: () => void all.delete(listener as Listener) };
    },
  };

  const endpoint = { port: 47475, spkiSha256: 'ab'.repeat(32) };
  const offers = new Map<string, { name: string; size: number }>();
  let sent = 0xa0;
  const answers: { [M in FileMethod]: (params: never) => unknown } = {
    'file.offer': ({ name, size }: { name: string; size: number }) => {
      if (drive.full) return { ...endpoint, refused: 'insufficient_space', needed: size + 1000 * MB, free: 740 * MB };
      return { ...endpoint, transferId: id(++sent), token: 'ft1_sample', name, size, chunkSize: 16 * MB };
    },
    'file.pull': ({ offerId }: { offerId: string }) => ({ ...endpoint, transferId: id(++sent), token: 'ft1_sample', chunkSize: 16 * MB, ...offers.get(offerId)! }),
    'file.token': ({ transferId }: { transferId: string }) => {
      if (drive.busy) throw new Error('Busy.');
      return { ...endpoint, transferId, token: 'ft1_sample' };
    },
    'file.cancel': () => endpoint,
  };
  const link: FileLink = {
    request: async <M extends FileMethod>(method: M, params: FileMethods[M]['params']) => {
      say(`${method} ${JSON.stringify(params)}`);
      return (answers[method] as (p: unknown) => FileMethods[M]['result'])(params);
    },
  };
  // The computer answers a pull with what it offered, so it has to know its offers.
  const emit = drive.emit;
  drive.emit = (event, payload) => {
    if (event === 'offer') offers.set((payload as { offerId: string }).offerId, payload as { name: string; size: number });
    emit(event, payload);
  };
  return { native, link, drive };
}

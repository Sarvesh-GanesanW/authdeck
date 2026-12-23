/** What the transfer screens show for each transfer, offer and share. Pure. */
import type { IncomingOffer, TransferRow } from '../../transfer/controller';
import { directionWords, pauseWords, sizeWords, speedWords, timeLeftWords } from '../../transfer/words';

export type RowAction = 'pause' | 'resume' | 'cancel' | 'retry' | 'open' | 'remove';

export interface RowView {
  name: string;
  /** "To MacBook" / "From MacBook". */
  direction: string;
  /** "42 MB", where the status doesn't say it. */
  size: string | null;
  /** 0 to 1. */
  progress: number;
  /** What the line under the name shows: still on its way, there, or stopped for good. */
  way: 'under-way' | 'done' | 'stopped';
  /** "1.1 GB of 1.8 GB", "Paused", "Saved", "Saved as report (1).pdf"… */
  status: string;
  /** "12 MB/s", while running. */
  speed: string | null;
  timeLeft: string | null;
  /** The failure in plain words, for a failed row. */
  problem: string | null;
  /** Why a paused row waits and what, if anything, the person can do. */
  note: string | null;
  /** Buttons, in the order they are drawn; the last one is the main one. */
  actions: RowAction[];
}

export const ACTION_LABELS: Record<RowAction, string> = {
  pause: 'Pause',
  resume: 'Resume',
  cancel: 'Cancel',
  retry: 'Try again',
  open: 'Open',
  remove: 'Remove',
};

function amountWords(row: TransferRow): string {
  return `${sizeWords(row.bytesDone)} of ${sizeWords(row.size)}`;
}

/** [platform] is `Platform.OS`; it decides whether a system pause names Android's battery setting. */
export function rowView(row: TransferRow, computerName: string, platform: string): RowView {
  const base = {
    name: row.name,
    direction: directionWords(row.direction, computerName),
    size: null,
    way: 'under-way' as const,
    progress: row.size > 0 ? Math.min(1, row.bytesDone / row.size) : row.state === 'done' ? 1 : 0,
    speed: null,
    timeLeft: null,
    problem: null,
    note: null,
  };
  // Resume or Try again waits for one of the download slots.
  if (row.queued) return { ...base, size: sizeWords(row.size), status: 'Waiting to start', actions: ['cancel'] };
  switch (row.state) {
    case 'running':
      return {
        ...base,
        status: amountWords(row),
        speed: speedWords(row.bytesPerSecond),
        timeLeft: timeLeftWords(row.size - row.bytesDone, row.bytesPerSecond),
        actions: ['cancel', 'pause'],
      };
    case 'paused': {
      const pause = pauseWords(row.pauseReason, platform);
      return { ...base, status: `${pause.label} at ${amountWords(row)}`, note: pause.note, actions: ['cancel', 'resume'] };
    }
    case 'waiting-token':
      return { ...base, size: sizeWords(row.size), status: `Waiting for ${computerName}`, actions: ['cancel'] };
    case 'failed':
      return { ...base, way: 'stopped', status: `Stopped at ${amountWords(row)}`, problem: row.failure?.message ?? 'It stopped.', actions: row.failure?.canRetry === false ? ['remove'] : ['remove', 'retry'] };
    case 'cancelled':
      return { ...base, size: sizeWords(row.size), way: 'stopped', status: 'Cancelled', actions: ['remove'] };
    case 'done':
      return row.direction === 'download'
        ? { ...base, size: sizeWords(row.size), way: 'done', status: row.savedName && row.savedName !== row.name ? `Saved as ${row.savedName}` : 'Saved', actions: row.savedUri ? ['remove', 'open'] : ['remove'] }
        : { ...base, way: 'done', status: `Sent, ${sizeWords(row.size)}`, actions: ['remove'] };
  }
}

/** Transfers moving or about to move: what the header's indicator stands for. */
export function activeRows(rows: readonly TransferRow[]): TransferRow[] {
  return rows.filter((row) => row.state === 'running' || row.state === 'waiting-token');
}

/** How far the active transfers are together, 0 to 1. */
export function overallProgress(rows: readonly TransferRow[]): number {
  const size = rows.reduce((n, row) => n + row.size, 0);
  return size > 0 ? rows.reduce((n, row) => n + row.bytesDone, 0) / size : 0;
}

/** What the incoming sheet says: one offer names the file, several count them. */
export function incomingSentence(offers: readonly IncomingOffer[]): string {
  const first = offers[0];
  if (!first) return '';
  const computers = new Set(offers.map((o) => o.computerName));
  if (offers.length === 1) return `${first.computerName} wants to send you ${first.name} (${sizeWords(first.size)})`;
  const from = computers.size === 1 ? first.computerName : 'Your computers';
  return `${from} ${computers.size === 1 ? 'wants' : 'want'} to send you ${offers.length} files (${sizeWords(offers.reduce((n, o) => n + o.size, 0))})`;
}

/** One line under the share sheet's title. */
export function sharedSummary(count: number, bytes: number): string {
  return `${count === 1 ? '1 file' : `${count} files`}, ${sizeWords(bytes)}.`;
}

/** The end of a long name that always stays in sight: the last letters and the ending that says what it is. */
const NAME_END = 12;

/** A long file name as its start, which may be cut, and its end. The two are drawn side by side, where a space at the seam would be lost. */
export function nameParts(name: string): [start: string, end: string] {
  const letters = [...name];
  if (letters.length <= NAME_END * 2) return [name, ''];
  return [letters.slice(0, -NAME_END).join('').replace(/ $/, '\u00a0'), letters.slice(-NAME_END).join('').replace(/^ /, '\u00a0')];
}

/** What the transfer screens show for each transfer, offer and share. Pure. */
import { type ChosenComputer, type IncomingOffer, isFinished, MAX_RUNNING_TRANSFERS, type TransferRow, type TransferView, type UnsentFile } from '../../transfer/controller';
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

/** How far a transfer is, 0 to 1. */
export function partOf(row: TransferRow | undefined): number {
  if (!row) return 0;
  return row.size > 0 ? Math.min(1, Math.max(0, row.bytesDone / row.size)) : row.state === 'done' ? 1 : 0;
}

/** [platform] is `Platform.OS`; it decides whether a system pause names Android's battery setting. */
export function rowView(row: TransferRow, computerName: string, platform: string): RowView {
  const base = {
    name: row.name,
    direction: directionWords(row.direction, computerName),
    size: null,
    way: 'under-way' as const,
    progress: partOf(row),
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

/** The first of a long list and how many are left out. Never just one: its own row takes no more room than the line that counts it. */
export function firstOf<T>(items: readonly T[], shown: number): { first: readonly T[]; more: number } {
  return items.length <= shown + 1 ? { first: items, more: 0 } : { first: items.slice(0, shown), more: items.length - shown };
}

/** The same for what did not get through: transfers that stopped, then files that never started, counted together. */
export function firstStopped(rows: readonly TransferRow[], unsent: readonly UnsentFile[], shown: number): { rows: readonly TransferRow[]; unsent: readonly UnsentFile[]; more: number } {
  const { first, more } = firstOf([...rows, ...unsent], shown);
  const ofRows = Math.min(rows.length, first.length);
  return { rows: rows.slice(0, ofRows), unsent: unsent.slice(0, first.length - ofRows), more };
}

export interface RowGroups {
  underWay: TransferRow[];
  stopped: TransferRow[];
  over: TransferRow[];
}

/** Several parts of the list ask for the same rows. */
const groupsOf = new WeakMap<readonly TransferRow[], RowGroups>();

/** The rows as the list draws them: on their way (those about to be come last), stopped with a reason, and over. */
export function rowGroups(rows: readonly TransferRow[]): RowGroups {
  const known = groupsOf.get(rows);
  if (known) return known;
  const groups = grouped(rows);
  groupsOf.set(rows, groups);
  return groups;
}

function grouped(rows: readonly TransferRow[]): RowGroups {
  const isStopped = (row: TransferRow) => row.state === 'failed' && !row.queued;
  const isOver = (row: TransferRow) => isFinished(row) && row.state !== 'failed';
  const underWay = rows.filter((row) => !isStopped(row) && !isOver(row));
  return { underWay: [...underWay.filter((row) => !row.queued), ...underWay.filter((row) => row.queued)], stopped: rows.filter(isStopped), over: rows.filter(isOver) };
}

/** The heading over files that did not get through. */
export function stoppedTitle(rows: readonly TransferRow[], unsent: readonly UnsentFile[]): string {
  const ways = new Set([...rows, ...unsent].map((file) => file.direction));
  if (ways.size > 1) return 'Not sent or saved';
  return ways.has('download') ? 'Not saved' : 'Not sent';
}

/** How many of them the one button tries again. */
export function triesAgain(rows: readonly TransferRow[], unsent: readonly UnsentFile[]): number {
  return rows.filter((row) => row.failure?.canRetry).length + unsent.filter((file) => file.canRetry).length;
}

/** Under the files that wait: why they do, and what makes them go on. */
export function waitingWords(waiting: readonly { agentId: string; computerName: string }[], connected: ChosenComputer | null, held: TransferView['held']): string {
  const others = [...new Set(waiting.filter((file) => file.agentId !== connected?.agentId).map((file) => file.computerName))];
  if (!connected || waiting.every((file) => file.agentId !== connected.agentId)) return `They start when ${others.join(' or ')} is connected again.`;
  const why = held?.agentId === connected.agentId ? `${connected.name} says: ${held.words}` : `${MAX_RUNNING_TRANSFERS} files move at a time. The next ones start while AuthDeck is open.`;
  return others.length > 0 ? `${why} The ones for ${others.join(' and ')} start when it is connected again.` : why;
}

type Counted = Pick<TransferView, 'rows' | 'queued' | 'queuedSends' | 'unsent'>;

/** The button that opens the list, with what there is to see in it. */
export function transfersLabel({ rows, queued, queuedSends, unsent }: Counted): string {
  const counts = (words: [number, string][]) => words.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`).join(', ');
  const going = counts([[activeRows(rows).length, 'moving'], [queued.length + queuedSends.length, 'waiting']]);
  const shown = going || counts([[rowGroups(rows).stopped.length + unsent.length, 'stopped']]);
  return shown ? `Transfers (${shown})` : 'Transfers';
}

/** The sign in the header while files move or wait: its arrow, how far the moving ones are together, and both in words. Null when there are none. */
export function signOf({ rows, queued, queuedSends }: Counted): { glyph: 'upload' | 'download'; percent: number; words: string } | null {
  const moving = activeRows(rows);
  const waiting = queued.length + queuedSends.length;
  if (moving.length + waiting === 0) return null;
  const isSending = queuedSends.length > 0 || moving.some((row) => row.direction === 'upload');
  const percent = Math.round(overallProgress(moving) * 100);
  const files = (n: number) => (n === 1 ? '1 file' : `${n} files`);
  const words = moving.length === 0 ? `${files(waiting)} waiting` : `${files(moving.length)} moving, ${percent} percent${waiting > 0 ? `, ${waiting} waiting` : ''}`;
  return { glyph: isSending ? 'upload' : 'download', percent, words };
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

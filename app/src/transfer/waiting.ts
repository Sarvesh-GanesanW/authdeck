/**
 * The files that wait to start and those that could not be moved, as they are kept on the device
 * between launches: neither the system ending the app nor a restart of the phone loses one. Pure;
 * what is read back is checked.
 */
import type { IncomingOffer, OutgoingFile, UnsentFile } from './controller';
import { isAgentId, isFields, isTransferId, isUri } from './saved';

type Unnamed<T> = Omit<T, 'computerName'>;

/** The file was being handed to the phone's own transfers as this one: it waits only if they don't know it. */
interface HandedOver {
  transferId?: string;
}

export interface SavedWaiting {
  /** When this was written, ms since the epoch: files that waited past WAITING_KEPT_MS ask before they go. */
  at: number;
  /** Files the person sent, in their order. */
  sends: ({ agentId: string; sendId?: string; file: OutgoingFile } & HandedOver)[];
  /** Offers the person said yes to, in their order. */
  saves: (Unnamed<IncomingOffer> & HandedOver)[];
  unsent: Unnamed<UnsentFile>[];
  /** Transfers that were on their way already: none of them is one of the files that wait here. */
  underWay?: string[];
}

/** As long as a computer keeps an offer waiting (docs/file-transfer.md). */
export const WAITING_KEPT_MS = 24 * 60 * 60 * 1000;

/** Android reads at most 2 MB back in one piece. This is about 4,000 files; more wait in memory only. */
export const MAX_WAITING_TEXT = 1_000_000;
/** A longer reason is cut: it is there to be read. */
const MAX_REASON = 1000;
const MAX_NAME = 1024;
/** As long as a computer takes a `requestId`. */
const MAX_SEND_ID = 64;

/** The text to write: all of it, or the first of each list, as many as fit. */
export function waitingText(waiting: SavedWaiting): string {
  let text = JSON.stringify(waiting);
  let keep = Math.max(waiting.sends.length, waiting.saves.length, waiting.unsent.length);
  while (text.length > MAX_WAITING_TEXT) {
    keep = Math.floor((keep * 0.99 * MAX_WAITING_TEXT) / text.length);
    text = JSON.stringify({ ...waiting, sends: waiting.sends.slice(0, keep), saves: waiting.saves.slice(0, keep), unsent: waiting.unsent.slice(0, keep) });
  }
  return text;
}

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

const handedOver = ({ transferId }: { transferId?: unknown }): HandedOver => (isTransferId(transferId) ? { transferId } : {});

function sendFrom(v: unknown): SavedWaiting['sends'][number] | null {
  if (!isFields(v) || !isAgentId(v.agentId) || !isFields(v.file)) return null;
  const { uri, name, size } = v.file;
  const sendId = isText(v.sendId, MAX_SEND_ID) ? { sendId: v.sendId } : {};
  return isUri(uri) && isText(name, MAX_NAME) && isSize(size) ? { agentId: v.agentId, ...sendId, file: { uri, name, size }, ...handedOver(v) } : null;
}

function saveFrom(v: unknown): SavedWaiting['saves'][number] | null {
  if (!isFields(v) || !isAgentId(v.agentId) || !isTransferId(v.offerId) || !isText(v.name, MAX_NAME) || !isSize(v.size)) return null;
  return { offerId: v.offerId, agentId: v.agentId, name: v.name, size: v.size, ...handedOver(v) };
}

function unsentFrom(v: unknown): SavedWaiting['unsent'][number] | null {
  if (!isFields(v) || !isAgentId(v.agentId) || !isText(v.name, MAX_NAME) || !isSize(v.size) || typeof v.reason !== 'string') return null;
  const file = { agentId: v.agentId, name: v.name, size: v.size, reason: v.reason.slice(0, MAX_REASON), canRetry: v.canRetry === true };
  if (v.direction === 'upload' && isText(v.key, MAX_NAME) && isUri(v.uri)) return { ...file, key: v.key, direction: 'upload', uri: v.uri };
  if (v.direction === 'download' && isTransferId(v.key)) return { ...file, key: v.key, direction: 'download' };
  return null;
}

function listOf<T>(v: unknown, read: (item: unknown) => T | null): T[] {
  return Array.isArray(v) ? v.map(read).filter((item): item is NonNullable<typeof item> => item !== null) : [];
}

/** Written text back to lists; entries that don't fit are dropped, and unreadable text is null. */
export function readWaiting(text: string | null): SavedWaiting | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isFields(parsed) || !isSize(parsed.at)) return null;
    const underWay = parsed.underWay === undefined ? {} : { underWay: listOf(parsed.underWay, (id) => (isTransferId(id) ? id : null)) };
    return { at: parsed.at, sends: listOf(parsed.sends, sendFrom), saves: listOf(parsed.saves, saveFrom), unsent: listOf(parsed.unsent, unsentFrom), ...underWay };
  } catch {
    return null;
  }
}

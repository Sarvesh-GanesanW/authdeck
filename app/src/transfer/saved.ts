/** What the transfer controller keeps on the device, checked when it is read back. Pure. */
import { EMPTY_SAVED, type SavedTransfers } from './controller';

const TRANSFER_ID = /^[0-9a-f]{32}$/;
/** Matches net/messages.ts isSafeAgentId's pattern. */
const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Picker and share URIs are short; anything longer isn't one this app saved. */
const MAX_URI = 8192;
/** The list keeps KEPT_FINISHED finished transfers and what is still open; one far longer than this is damage, not history. */
const MAX_ENTRIES = 5000;

type Fields = Record<string, unknown>;
export const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Transfer ids and offer ids look alike. */
export const isTransferId = (v: unknown): v is string => typeof v === 'string' && TRANSFER_ID.test(v);
export const isAgentId = (v: unknown): v is string => typeof v === 'string' && AGENT_ID.test(v);
export const isUri = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_URI;

function listOf<T>(v: unknown, keep: (item: unknown) => item is T): T[] {
  return Array.isArray(v) ? v.slice(0, MAX_ENTRIES).filter(keep) : [];
}

function owners(v: unknown): SavedTransfers['owners'] {
  const out: SavedTransfers['owners'] = {};
  if (!isFields(v)) return out;
  for (const [transferId, owner] of Object.entries(v).slice(0, MAX_ENTRIES)) {
    if (!isTransferId(transferId) || !isFields(owner) || !isAgentId(owner.agentId)) continue;
    out[transferId] = { agentId: owner.agentId, ...(isUri(owner.sourceUri) ? { sourceUri: owner.sourceUri } : {}), ...(owner.gone === true ? { gone: true } : {}) };
  }
  return out;
}

const isCancel = (v: unknown): v is SavedTransfers['cancels'][number] => isFields(v) && isAgentId(v.agentId) && (isTransferId(v.transferId) || isTransferId(v.offerId));

/** Saved text back to state; entries that don't fit are dropped, and unreadable text is empty state. */
export function readSavedTransfers(text: string | null): SavedTransfers {
  if (text === null) return EMPTY_SAVED;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return EMPTY_SAVED;
  }
  if (!isFields(parsed)) return EMPTY_SAVED;
  return {
    owners: owners(parsed.owners),
    pausedByPerson: listOf(parsed.pausedByPerson, isTransferId),
    autoSave: listOf(parsed.autoSave, isAgentId),
    cancels: listOf(parsed.cancels, isCancel),
  };
}

/**
 * File transfers as the agent window shows them: one Activity row per file sent or received, kept
 * current from the agent's transfer events, and the notification each finished one gets. Pure:
 * the clock and device names are passed in. Types only from elsewhere, so tests load it as is.
 */
import type { AgentEvent, TransferEvent } from '../../../agent/src/events';

/** Transfer rows kept; older finished ones drop off first. */
export const TRANSFER_ROW_LIMIT = 30;
/** Waiting files of one device with a row of their own: the ones it takes next. The rest share a row. */
export const WAITING_ROWS_SHOWN = 20;
/** The id of a shared row: this, then the id of the last file in it. */
const REST = 'rest-';

export type TransferRowState = 'waiting' | 'moving' | 'done' | 'failed' | 'cancelled';

/** One row as the window gets it. Never a full path. */
export interface TransferRowView {
  /** Stable for the row's life: the offer's id for a send, the transfer's id for a receive. */
  rowId: string;
  at: number;
  /** send: this computer to the device; receive: the device to this computer. */
  direction: 'send' | 'receive';
  deviceName: string;
  name: string;
  size: number;
  bytesDone: number;
  bytesPerSecond: number;
  state: TransferRowState;
  /** For a waiting send: whether the device is online, so the row can say what it waits for. */
  deviceConnected: boolean;
  /** Why it failed or stopped, in plain words. */
  reason: string | null;
  /** A finished receive the window can show in its folder. */
  canShow: boolean;
}

/** What the main process keeps per row besides the view. */
interface TransferRow extends Omit<TransferRowView, 'deviceName' | 'deviceConnected' | 'canShow'> {
  deviceId: string;
  /** Set once the device takes an offer, or for a receive from the start. */
  transferId: string | null;
  /** A finished receive: where the agent saved it, and the receive folder at that time. */
  saved: { path: string; folder: string } | null;
}

export interface DeviceNames {
  name(deviceId: string): string;
  isConnected(deviceId: string): boolean;
}

/** A notification for a finished transfer: never a path, only names. */
export interface TransferNotice {
  title: string;
  body: string;
  /** The other side. */
  deviceName: string;
  /** Clicking it shows this row's file in its folder. */
  showRowId: string | null;
}

function failureReason(outcome: 'declined' | 'expired' | 'changed', deviceName: string): string {
  switch (outcome) {
    case 'declined':
      return `${deviceName} declined it`;
    case 'expired':
      return `${deviceName} didn't take it in time`;
    case 'changed':
      return `It changed on this computer before ${deviceName} took it`;
  }
}

/** An event that changes the transfer rows and nothing else. Every file has several, and files come by the hundred. */
export const isTransferEvent = (event: AgentEvent | undefined): event is TransferEvent => event?.type.startsWith('transfer.') ?? false;

/** The transfer rows, fed every transfer event the agent sends. */
export class TransferBook {
  private rows: TransferRow[] = [];
  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  /**
   * Applies one event. `receiveDir` is the receive folder now (kept with a finished receive, for
   * Show in Finder's check). Returns the notification to show, if the event finished a transfer.
   */
  apply(event: TransferEvent, names: DeviceNames, receiveDir: string): TransferNotice | null {
    switch (event.type) {
      case 'transfer.offered':
        this.add({ rowId: event.offerId, at: this.now(), direction: 'send', deviceId: event.deviceId, name: event.name, size: event.size, bytesDone: 0, bytesPerSecond: 0, state: 'waiting', reason: null, transferId: null, saved: null });
        return null;
      case 'transfer.offerEnded': {
        const row = this.rows.find((r) => r.rowId === event.offerId);
        if (!row) return null;
        if (event.outcome === 'accepted') {
          row.transferId = event.transferId ?? null;
          row.state = 'moving';
        } else if (event.outcome === 'cancelled') {
          this.stop(row, 'cancelled', 'Cancelled before it was taken');
        } else {
          this.stop(row, 'failed', failureReason(event.outcome, names.name(row.deviceId)));
        }
        return null;
      }
      case 'transfer.progress': {
        const row = this.rowFor(event.transferId, event.direction, event.deviceId, event.name, event.bytesTotal);
        if (row.state !== 'waiting' && row.state !== 'moving') return null;
        row.state = 'moving';
        row.bytesDone = event.bytesDone;
        row.bytesPerSecond = event.bytesPerSecond;
        return null;
      }
      case 'transfer.ended': {
        const row = this.rowFor(event.transferId, event.direction, event.deviceId, event.name, 0);
        if (event.outcome === 'cancelled') {
          this.stop(row, 'cancelled', 'Cancelled');
          return null;
        }
        const deviceName = names.name(row.deviceId);
        if (event.outcome === 'expired') {
          this.stop(row, 'failed', row.direction === 'send' ? `${deviceName} stopped downloading it` : `${deviceName} stopped sending it`);
          return null;
        }
        row.state = 'done';
        row.bytesDone = row.size;
        row.bytesPerSecond = 0;
        if (event.direction === 'upload' && event.savedPath) {
          row.saved = { path: event.savedPath, folder: event.receiveDir || receiveDir };
          row.name = baseName(event.savedPath);
          return { title: 'AuthDeck', body: `${deviceName} sent ${row.name}`, deviceName, showRowId: row.rowId };
        }
        return { title: 'AuthDeck', body: `Sent ${row.name} to ${deviceName}`, deviceName, showRowId: null };
      }
    }
  }

  /** Newest first. Hundreds of files waiting for one device are not hundreds of rows. */
  views(names: DeviceNames): TransferRowView[] {
    const view = (row: TransferRow): TransferRowView => ({
      rowId: row.rowId,
      at: row.at,
      direction: row.direction,
      deviceName: names.name(row.deviceId),
      name: row.name,
      size: row.size,
      bytesDone: row.bytesDone,
      bytesPerSecond: row.bytesPerSecond,
      state: row.state,
      deviceConnected: names.isConnected(row.deviceId),
      reason: row.reason,
      canShow: row.saved !== null,
    });
    const rests = [...new Set(this.rows.map((row) => row.deviceId))].map((deviceId) => this.sharingARow(deviceId));
    const shared = new Set(rests.flat());
    return this.rows.flatMap((row) => {
      if (!shared.has(row)) return [view(row)];
      const rest = rests.find(([first]) => first === row);
      if (!rest) return [];
      return [{ ...view(row), rowId: `${REST}${row.rowId}`, name: `${rest.length} more files`, size: rest.reduce((sum, r) => sum + r.size, 0) }];
    });
  }

  /** The waiting files of a device that share one row, newest first; none while they are few. */
  private sharingARow(deviceId: string): TransferRow[] {
    const waiting = this.rows.filter((row) => row.deviceId === deviceId && row.state === 'waiting');
    const rest = waiting.slice(0, Math.max(0, waiting.length - WAITING_ROWS_SHOWN));
    return rest.length > 1 ? rest : [];
  }

  /** Where a finished receive was saved, with the receive folder at the time. */
  saved(rowId: string): { path: string; folder: string } | null {
    return this.rows.find((row) => row.rowId === rowId)?.saved ?? null;
  }

  /** The ids the agent cancels a row by: the transfer once there is one, else the offer; all of them for a shared row. */
  cancelIds(rowId: string): string[] {
    const last = rowId.startsWith(REST) ? this.rows.find((r) => r.rowId === rowId.slice(REST.length)) : undefined;
    if (last) return this.sharingARow(last.deviceId).map((r) => r.rowId);
    const row = this.rows.find((r) => r.rowId === rowId);
    if (!row || (row.state !== 'waiting' && row.state !== 'moving')) return [];
    const id = row.transferId ?? (row.direction === 'send' ? row.rowId : null);
    return id === null ? [] : [id];
  }

  private rowFor(transferId: string, direction: 'upload' | 'download', deviceId: string, name: string, size: number): TransferRow {
    const existing = this.rows.find((row) => row.transferId === transferId);
    if (existing) {
      if (size > 0) existing.size = size;
      return existing;
    }
    const row: TransferRow = {
      rowId: transferId,
      at: this.now(),
      direction: direction === 'upload' ? 'receive' : 'send',
      deviceId,
      name,
      size,
      bytesDone: 0,
      bytesPerSecond: 0,
      state: 'moving',
      reason: null,
      transferId,
      saved: null,
    };
    this.add(row);
    return row;
  }

  private stop(row: TransferRow, state: 'failed' | 'cancelled', reason: string): void {
    row.state = state;
    row.reason = reason;
    row.bytesPerSecond = 0;
  }

  /** Newest first; past the limit, the oldest finished row goes (an open one never does). */
  private add(row: TransferRow): void {
    this.rows.unshift(row);
    while (this.rows.length > TRANSFER_ROW_LIMIT) {
      const oldestFinished = [...this.rows].reverse().find((r) => r.state !== 'waiting' && r.state !== 'moving');
      if (!oldestFinished) break;
      this.rows.splice(this.rows.indexOf(oldestFinished), 1);
    }
  }
}

/** The last part of a path, for either separator; the renderer and notifications never get more. */
function baseName(file: string): string {
  return file.split(/[\\/]/).pop() || file;
}

/** "~/Downloads/AuthDeck" for a folder in the home folder; the path as is otherwise. */
export function shortFolder(folder: string, home: string): string {
  if (folder === home) return '~';
  const separator = home.includes('\\') ? '\\' : '/';
  return folder.startsWith(home + separator) ? `~${separator}${folder.slice(home.length + 1)}` : folder;
}

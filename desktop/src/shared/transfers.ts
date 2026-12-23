/**
 * File transfers as the agent window shows them: one Activity row per file sent or received, kept
 * current from the agent's transfer events, and the notification each finished one gets. Pure:
 * the clock and device names are passed in. Types only from elsewhere, so tests load it as is.
 */
import type { TransferEvent } from '../../../agent/src/events';

/** Transfer rows kept; older finished ones drop off first. */
export const TRANSFER_ROW_LIMIT = 30;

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
  /** Clicking it shows this row's file in its folder. */
  showRowId: string | null;
}

function failureReason(outcome: 'declined' | 'expired' | 'changed', deviceName: string): string {
  switch (outcome) {
    case 'declined':
      return `${deviceName} declined it`;
    case 'expired':
      return `${deviceName} didn't take it within 10 minutes`;
    case 'changed':
      return `It changed on this computer before ${deviceName} took it`;
  }
}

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
          return { title: 'AuthDeck', body: `${deviceName} sent ${row.name}`, showRowId: row.rowId };
        }
        return { title: 'AuthDeck', body: `Sent ${row.name} to ${deviceName}`, showRowId: null };
      }
    }
  }

  views(names: DeviceNames): TransferRowView[] {
    return this.rows.map((row) => ({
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
    }));
  }

  /** Where a finished receive was saved, with the receive folder at the time. */
  saved(rowId: string): { path: string; folder: string } | null {
    return this.rows.find((row) => row.rowId === rowId)?.saved ?? null;
  }

  /** The id the agent cancels a row by: the transfer once there is one, else the offer. */
  cancelId(rowId: string): string | null {
    const row = this.rows.find((r) => r.rowId === rowId);
    if (!row || (row.state !== 'waiting' && row.state !== 'moving')) return null;
    return row.transferId ?? (row.direction === 'send' ? row.rowId : null);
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

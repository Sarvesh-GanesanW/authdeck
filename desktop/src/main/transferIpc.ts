/**
 * The agent window's file-transfer channels. Only the agent window may use them (a dropped path is
 * a file sent off this computer), and every argument is checked before FileSending sees it.
 */
import type { IpcMain, IpcMainEvent } from 'electron';
import { IPC } from '../shared/state.ts';
import type { FileSending } from './fileSending.ts';

/** No person drops more. What is over MAX_FILES_AT_ONCE and under this gets an answer from FileSending. */
export const MAX_DROPPED_FILES = 100_000;
const MAX_PATH_LENGTH = 4096;
const MAX_ROW_ID_LENGTH = 64;

export interface TransferIpcDeps {
  sending: Pick<FileSending, 'send' | 'pickAndSend' | 'cancel' | 'showReceived'>;
  /** True for a message from the agent window (not the deck, not anything else). */
  isFromAgentWindow(event: IpcMainEvent): boolean;
  isAbsolute(file: string): boolean;
  /** Where a failure goes (the console); the person already saw a dialog, or nothing happened. */
  log(line: string): void;
}

function isRowId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ROW_ID_LENGTH;
}

/** Absolute paths only, at most MAX_DROPPED_FILES; null for anything else. */
export function droppedPaths(value: unknown, isAbsolute: (file: string) => boolean): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DROPPED_FILES) return null;
  if (!value.every((file) => typeof file === 'string' && file.length <= MAX_PATH_LENGTH && isAbsolute(file))) return null;
  return value as string[];
}

export function registerTransferIpc(ipc: Pick<IpcMain, 'on'>, deps: TransferIpcDeps): void {
  const on = (channel: string, handle: (...args: unknown[]) => Promise<void> | undefined) => {
    ipc.on(channel, (event, ...args: unknown[]) => {
      if (!deps.isFromAgentWindow(event)) return;
      handle(...args)?.catch((err: unknown) => deps.log(`File transfer: ${channel} failed: ${(err as Error).message}`));
    });
  };
  on(IPC.sendFiles, (paths) => {
    const checked = droppedPaths(paths, deps.isAbsolute);
    return checked ? deps.sending.send(checked) : undefined;
  });
  on(IPC.pickFilesToSend, () => deps.sending.pickAndSend());
  on(IPC.cancelTransfer, (rowId) => (isRowId(rowId) ? deps.sending.cancel(rowId) : undefined));
  on(IPC.showReceivedFile, (rowId) => (isRowId(rowId) ? deps.sending.showReceived(rowId) : undefined));
}

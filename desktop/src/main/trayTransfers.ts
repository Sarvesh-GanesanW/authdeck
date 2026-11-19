/** The tray's "Send Files to Pixel 8…" entries: one per phone or tablet that can receive. */
import type { MenuItemConstructorOptions } from 'electron';
import type { ReceiverView } from '../shared/state.ts';

/** macOS menus use title case; Windows and Linux menus use sentence case. */
export function sendFilesLabel(deviceName: string, isMac: boolean): string {
  return isMac ? `Send Files to ${deviceName}…` : `Send files to ${deviceName}…`;
}

export function sendFilesTrayItems(receivers: readonly ReceiverView[], isMac: boolean, send: (deviceId: string) => void): MenuItemConstructorOptions[] {
  return receivers.map((receiver) => ({ label: sendFilesLabel(receiver.deviceName, isMac), click: () => send(receiver.deviceId) }));
}

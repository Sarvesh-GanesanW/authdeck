/** The tray's "Send Files to Pixel 8…" entries: one per phone or tablet that can receive. */
import type { MenuItemConstructorOptions } from 'electron';
import type { ReceiverView } from '../shared/state.ts';

/** Windows and Linux menus treat a single `&` as a mnemonic prefix; double it to show a literal `&`. */
export function escapeMenuLabel(label: string, isMac: boolean): string {
  return isMac ? label : label.replaceAll('&', '&&');
}

/** macOS menus use title case; Windows and Linux menus use sentence case. */
export function sendFilesLabel(deviceName: string, isMac: boolean): string {
  const name = escapeMenuLabel(deviceName, isMac);
  return isMac ? `Send Files to ${name}…` : `Send files to ${name}…`;
}

export function sendFilesTrayItems(receivers: readonly ReceiverView[], isMac: boolean, send: (deviceId: string) => void): MenuItemConstructorOptions[] {
  return receivers.map((receiver) => ({ label: sendFilesLabel(receiver.deviceName, isMac), click: () => send(receiver.deviceId) }));
}

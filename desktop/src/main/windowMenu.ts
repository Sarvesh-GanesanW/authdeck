/**
 * The menu of the right mouse button in the agent window: what can be done with the device or the file
 * under the pointer, and beside them what the window offers. Every item does what a button of the
 * window or an item of the tray does, and asks what they ask.
 */
import type { MenuItemConstructorOptions } from 'electron';
import { isComputerDeck, showsPairing, showsWebsites, type MenuTarget, type ViewState } from '../shared/state.ts';
import { showInFolderLabel } from '../renderer/format.ts';
import { escapeMenuLabel, sendFilesLabel, sendFilesTrayItems } from './trayTransfers.ts';

export interface WindowMenuActions {
  sendFiles(deviceId: string): void;
  unpair(deviceId: string): void;
  pairAnother(): void;
  openDeck(): void;
  resetDeck(): void;
  cancelTransfer(rowId: string): void;
  showReceived(rowId: string): void;
  /** Shows a PIN for this website; with null, takes it back. */
  showWebsitePin(origin: string | null): void;
  removeWebsite(origin: string): void;
  addFolder(): void;
}

/** macOS menus use title case; Windows and Linux menus use sentence case. */
const LABELS = {
  mac: { open: 'Open Deck', openHere: 'Open a Deck Here', reset: 'Reset Deck…', unpairDeck: 'Unpair Deck…', pair: 'Pair Another Device', cancel: 'Cancel Transfer', showPin: 'Show PIN', hidePin: 'Hide PIN', takeAway: 'Take Away…', addFolder: 'Add a Project Folder…' },
  other: { open: 'Open deck', openHere: 'Open a deck here', reset: 'Reset deck…', unpairDeck: 'Unpair deck…', pair: 'Pair another device', cancel: 'Cancel transfer', showPin: 'Show PIN', hidePin: 'Hide PIN', takeAway: 'Take away…', addFolder: 'Add a project folder…' },
};
const LINE: MenuItemConstructorOptions = { type: 'separator' };

/** Empty while the window shows no devices: starting, stopped or pairing. */
export function windowMenuItems(target: MenuTarget, state: ViewState, actions: WindowMenuActions): MenuItemConstructorOptions[] {
  if (state.agent.state !== 'running' || showsPairing(state)) return [];
  const isMac = state.platform === 'macos';
  const labels = isMac ? LABELS.mac : LABELS.other;
  if (showsWebsites(state)) {
    const site = state.websites?.websites.find((w) => w.origin === target.site);
    if (!site) return [{ label: labels.addFolder, click: () => actions.addFolder() }];
    const shown = state.websitePin?.site === site.origin;
    // A page on this computer isn't on the list, so there is no PIN for it (renderer/websites.ts).
    const pin = site.origin.startsWith('https://') ? [{ label: shown ? labels.hidePin : labels.showPin, click: () => actions.showWebsitePin(shown ? null : site.origin) }, LINE] : [];
    return [...pin, { label: labels.takeAway, click: () => actions.removeWebsite(site.origin) }];
  }
  const device = state.devices.find((d) => d.deviceId === target.deviceId);
  if (device && isComputerDeck(device)) {
    return [
      { label: labels.open, click: () => actions.openDeck() },
      LINE,
      { label: labels.reset, click: () => actions.resetDeck() },
      { label: labels.unpairDeck, click: () => actions.unpair(device.deviceId) },
    ];
  }
  if (device) {
    const receives = state.receiveDir !== null && state.receivers.some((r) => r.deviceId === device.deviceId);
    return [
      { label: sendFilesLabel(device.deviceName, isMac), enabled: receives, click: () => actions.sendFiles(device.deviceId) },
      LINE,
      { label: `Unpair ${escapeMenuLabel(device.deviceName, isMac)}…`, click: () => actions.unpair(device.deviceId) },
    ];
  }
  const file = state.transfers.find((t) => t.rowId === target.rowId);
  if (file && (file.state === 'waiting' || file.state === 'moving')) return [{ label: labels.cancel, click: () => actions.cancelTransfer(file.rowId) }];
  if (file?.canShow) return [{ label: showInFolderLabel(state.platform), click: () => actions.showReceived(file.rowId) }];
  const send = sendFilesTrayItems(state.receiveDir === null ? [] : state.receivers, isMac, (deviceId) => actions.sendFiles(deviceId));
  return [
    ...send,
    ...(send.length > 0 ? [LINE] : []),
    { label: labels.pair, click: () => actions.pairAnother() },
    { label: state.devices.some(isComputerDeck) ? labels.open : labels.openHere, click: () => actions.openDeck() },
  ];
}

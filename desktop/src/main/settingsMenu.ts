/**
 * The agent window's small settings menu, by the status in the title bar. It holds the one
 * setting the footer has no room for: where received files are saved. On Linux it also ends the
 * program, since a desktop without a tray has no other place for that.
 */
import type { MenuItemConstructorOptions } from 'electron';
import type { ReceiveDirView } from '../shared/state.ts';
import { escapeMenuLabel } from './trayTransfers.ts';

export interface SettingsActions {
  chooseReceiveDir(): void;
  /** Given on Linux only. */
  quit?: () => void;
}

/** macOS menus use title case; Windows and Linux menus use sentence case. */
export function settingsMenuItems(receiveDir: ReceiveDirView, isMac: boolean, actions: SettingsActions): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [
    { label: isMac ? 'Save Received Files To' : 'Save received files to', enabled: false },
    // macOS shows a menu item's tooltip; the button's own tooltip has the full path everywhere.
    { label: escapeMenuLabel(receiveDir.short, isMac), enabled: false, toolTip: receiveDir.full },
    { label: isMac ? 'Choose Another Folder…' : 'Choose another folder…', click: () => actions.chooseReceiveDir() },
  ];
  const { quit } = actions;
  if (quit) items.push({ type: 'separator' }, { label: 'Quit AuthDeck Agent', click: () => quit() });
  return items;
}

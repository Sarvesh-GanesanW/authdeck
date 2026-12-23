import { app, net, session, type DownloadItem, type Session } from 'electron';
import path from 'node:path';
import { COMPUTER_DECK_SCHEME } from '../../../../agent/src/protocol.ts';
import { isDeckDownload, serveDeck } from './scheme.ts';

/** The deck's own browser profile: its storage never mixes with the agent window's. */
export const DECK_PARTITION = 'persist:computer-deck';

/** Key clicks write to the clipboard (2FA copy on Wayland); nothing else is ever granted. */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(['clipboard-sanitized-write']);

function askWhereToSave(item: DownloadItem): void {
  if (!isDeckDownload(item.getURL())) {
    item.cancel();
    return;
  }
  // No save path set: Electron shows the save dialog with these options.
  item.setSaveDialogOptions({ title: 'Save Deck Backup', defaultPath: path.join(app.getPath('downloads'), item.getFilename()) });
}

/** Forgets everything the deck page kept in its browser storage (pages, settings, keys). */
export function clearDeckBrowserStorage(): Promise<void> {
  return session.fromPartition(DECK_PARTITION).clearStorageData();
}

/** Sets the deck session up once: its files, its permissions and its downloads. */
export function deckSession(exportRoot: string, agentPort: () => number): Session {
  const deck = session.fromPartition(DECK_PARTITION);
  if (deck.protocol.isProtocolHandled(COMPUTER_DECK_SCHEME)) return deck;
  serveDeck(deck.protocol, exportRoot, agentPort, (url) => net.fetch(url));
  deck.setPermissionRequestHandler((_webContents, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
  deck.setPermissionCheckHandler((_webContents, permission) => ALLOWED_PERMISSIONS.has(permission));
  deck.setDevicePermissionHandler(() => false);
  deck.on('will-download', (_event, item) => askWhereToSave(item));
  return deck;
}

/**
 * The computer deck's preload: exposes window.authdeckDeck (shared/deckBridge.ts) and nothing
 * else. Each method is one ipcRenderer.invoke on its channel (shared/deckIpc.ts); the main
 * process checks every argument. Events reach the page without Electron's event object.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { DECK_BRIDGE_GLOBAL, DECK_BRIDGE_VERSION, type DeckBridge, type DeckPlatform } from '../shared/deckBridge.ts';
import { DECK_IPC } from '../shared/deckIpc.ts';
import { computerNameFromArgv } from '../main/deck/computerNameArgument.ts';

function deckPlatform(): DeckPlatform {
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'windows';
  return 'linux';
}

function subscribe<T extends unknown[]>(channel: string, listener: (...args: T) => void): () => void {
  const forward = (_event: IpcRendererEvent, ...args: unknown[]) => listener(...(args as T));
  ipcRenderer.on(channel, forward);
  return () => {
    ipcRenderer.removeListener(channel, forward);
  };
}

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>;

const bridge: DeckBridge = {
  version: DECK_BRIDGE_VERSION,
  platform: deckPlatform(),
  computerName: computerNameFromArgv(process.argv, 'This computer'),
  agent: {
    address: () => invoke(DECK_IPC.agentAddress),
    pairingTicket: () => invoke(DECK_IPC.agentPairingTicket),
    pairingDone: () => invoke(DECK_IPC.agentPairingDone),
    askToPairAgain: () => invoke(DECK_IPC.agentAskToPairAgain),
  },
  secrets: {
    protection: () => invoke(DECK_IPC.secretsProtection),
    get: (name) => invoke(DECK_IPC.secretsGet, name),
    set: (name, value) => invoke(DECK_IPC.secretsSet, name, value),
    delete: (name) => invoke(DECK_IPC.secretsDelete, name),
  },
  files: {
    readText: (path) => invoke(DECK_IPC.filesReadText, path),
    writeText: (path, text, options) => invoke(DECK_IPC.filesWriteText, path, text, options),
    list: (folder) => invoke(DECK_IPC.filesList, folder),
    remove: (path) => invoke(DECK_IPC.filesRemove, path),
    removeFolder: (folder) => invoke(DECK_IPC.filesRemoveFolder, folder),
  },
  lock: {
    state: () => invoke(DECK_IPC.lockState),
    confirm: (input) => invoke(DECK_IPC.lockConfirm, input),
    setPasscode: (input) => invoke(DECK_IPC.lockSetPasscode, input),
    setEnabled: (enabled) => invoke(DECK_IPC.lockSetEnabled, enabled),
    relock: () => invoke(DECK_IPC.lockRelock),
    onRelocked: (listener) => subscribe(DECK_IPC.lockRelocked, () => listener()),
  },
  window: {
    requestAttention: (attention) => invoke(DECK_IPC.windowRequestAttention, attention),
    protectContent: (on) => invoke(DECK_IPC.windowProtectContent, on),
    isVisible: () => invoke(DECK_IPC.windowIsVisible),
    onVisibilityChanged: (listener) => subscribe<[boolean]>(DECK_IPC.windowVisibility, (visible) => listener(visible === true)),
  },
  clipboard: {
    writeSecret: (text, clearAfterMs) => invoke(DECK_IPC.clipboardWriteSecret, text, clearAfterMs),
  },
  deck: {
    askToReset: () => invoke(DECK_IPC.deckAskToReset),
  },
};

contextBridge.exposeInMainWorld(DECK_BRIDGE_GLOBAL, bridge);

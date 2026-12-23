import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { IPC, type DesktopApi, type ViewState } from '../shared/state';

const api: DesktopApi = {
  onState(listener) {
    ipcRenderer.on(IPC.state, (_event, state: ViewState) => listener(state));
    ipcRenderer.send(IPC.ready);
  },
  openPairing: () => ipcRenderer.send(IPC.openPairing),
  copyAddress: () => ipcRenderer.send(IPC.copyAddress),
  unpair: (deviceId) => ipcRenderer.send(IPC.unpair, deviceId),
  setPairingRequested: (requested) => ipcRenderer.send(IPC.setPairingRequested, requested),
  setStartAtSignIn: (enabled) => ipcRenderer.send(IPC.setStartAtSignIn, enabled),
  chooseCommandRunner: (anchor) => ipcRenderer.send(IPC.chooseCommandRunner, anchor),
  openAccessibilitySettings: () => ipcRenderer.send(IPC.openAccessibilitySettings),
  retryStart: () => ipcRenderer.send(IPC.retryStart),
  endGrant: (grantId) => ipcRenderer.send(IPC.endGrant, grantId),
  endAllGrants: () => ipcRenderer.send(IPC.endAllGrants),
  chooseCliPath: (anchor) => ipcRenderer.send(IPC.chooseCliPath, anchor),
  openDeck: () => ipcRenderer.send(IPC.openDeck),
  resetDeck: () => ipcRenderer.send(IPC.resetDeck),
  sendDroppedFiles: (files) => {
    // Something dragged from a web page has no path on disk; it is left out. Folders are refused by the agent.
    const paths = files.map((file) => webUtils.getPathForFile(file)).filter((file) => file !== '');
    if (paths.length > 0) ipcRenderer.send(IPC.sendFiles, paths);
  },
  pickFilesToSend: () => ipcRenderer.send(IPC.pickFilesToSend),
  cancelTransfer: (rowId) => ipcRenderer.send(IPC.cancelTransfer, rowId),
  showReceivedFile: (rowId) => ipcRenderer.send(IPC.showReceivedFile, rowId),
  openSettings: (anchor) => ipcRenderer.send(IPC.openSettings, anchor),
  openMenu: (target, at) => ipcRenderer.send(IPC.openMenu, target, at),
};

contextBridge.exposeInMainWorld('authdeck', api);

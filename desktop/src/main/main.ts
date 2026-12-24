import { BrowserWindow, Menu, Notification, app, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, protocol, shell, systemPreferences, type IpcMainEvent, type MenuItemConstructorOptions } from 'electron';
import path from 'node:path';
import type { RunningAgent } from '../../../agent/src/agent';
import { authdeckHome } from '../../../agent/src/config';
import { currentPlatform } from '../../../agent/src/host';
import { IPC, isComputerDeck, showsPairing, showsWebsites, type AnchorRect, type CliPathState, type MenuPoint, type MenuTarget, type ReceiverView, type ViewState } from '../shared/state';
import { isTransferEvent, type TransferNotice } from '../shared/transfers';
import { HEADER_HEIGHT, WINDOW_LOOK, type WindowLook } from '../shared/windowLook';
import { AgentHost } from './agentHost';
import { CliPathCancelled, CliPathError, cliPathState, installCli, refreshCli, removeCli } from './cliPath';
import { cliLayout, cliSystem } from './cliPathSystem';
import { applyCommandRunner, commandRunner } from './commandRunner';
import { ComputerDeck } from './deck/computerDeck';
import { DECK_SCHEME_PRIVILEGES } from './deck/scheme';
import { textMenuItems } from './deck/textMenu';
import { DeckRouting } from './deckRouting';
import { PairingSync, type PairingControl } from './pairingSync';
import { settingsMenuItems } from './settingsMenu';
import { diskFiles, FileSending, type SendingUi } from './fileSending';
import { licencesPath, readLicences } from './licences';
import { reachNoOutsideServer } from './outsideServers';
import { endGrantsOnLockAndSleep } from './powerEvents';
import { isStartAtSignInEnabled, setStartAtSignIn, startedHidden, WINDOWS_APP_ID } from './startAtSignIn';
import { Throttle } from './throttle';
import { notificationOptions } from './notificationText';
import { registerTransferIpc } from './transferIpc';
import { TransferNotices } from './transferNotices';
import { AgentTray } from './tray';
import { escapeMenuLabel } from './trayTransfers';
import { WebsiteWindow } from './websites';
import { windowMenuItems } from './windowMenu';

const platform = currentPlatform();
const isMac = platform === 'macos';
const isWindows = platform === 'windows';
const resources = path.join(__dirname, 'resources');
/** Windows picks the drawing made for each size out of the .ico; a Mac takes the icon of the app itself. */
const windowIcon = isMac ? undefined : path.join(resources, isWindows ? 'icon.ico' : 'icon.png');
const ACCESSIBILITY_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
/** Files on their way redraw the window at most this often. */
const TRANSFERS_PUBLISH_MS = 250;
/** A device menu item clicked as the menu closes still counts if it arrives within this. */
const MENU_CLICK_GRACE_MS = 250;
const MAX_IPC_ID_LENGTH = 256;
/** The longest address the window hands over; websites.ts takes far shorter ones and says what is wrong. */
const MAX_TYPED_LENGTH = 2048;

let window: BrowserWindow | null = null;
let windowReadyToShow = false;
let pendingShow = false;
let tray: AgentTray | null = null;
let quitting = false;
let pairingRequested = false;
let websitesRequested = false;
let needsAccessibility = false;
let cliPath: CliPathState | null = null;
// Kept until clicked, closed or failed, so GC cannot drop a live notification's click listener.
const liveNotifications = new Set<Notification>();
const cli = cliLayout(platform);
const pairingSync = new PairingSync((message) => console.error(message));

const home = authdeckHome();
const host = new AgentHost(
  home,
  app.getName(),
  (event) => {
    if (isTransferEvent(event)) return transfersPublish.request();
    if (event?.type === 'device.paired') pairingRequested = false;
    deckRouting.agentChanged(event);
    publishState();
  },
  (notice) => transferNotices.add(notice),
  { onAsk: (question) => websites.ask(question) },
);
const transfersPublish = new Throttle(() => publishState({ updateTray: false }), TRANSFERS_PUBLISH_MS);
const transferNotices = new TransferNotices(showTransferNotice);

// The name the installer gives the shortcuts and the sign-in entry: with it Windows shows the app's own name
// and icon on notifications, and one button for both in the taskbar.
if (isWindows && app.isPackaged) app.setAppUserModelId(WINDOWS_APP_ID);

// Before the app is ready, as Electron requires: the deck's page gets a real, secure origin.
protocol.registerSchemesAsPrivileged([DECK_SCHEME_PRIVILEGES]);
reachNoOutsideServer(app);
const deck = new ComputerDeck({
  home,
  platform,
  outDir: __dirname,
  icon: windowIcon,
  agentHost: host,
  agentWindowServesPairing: () => windowOnScreen() && showsPairing(viewState()),
  isQuitting: () => quitting,
  onShownOrHidden: () => syncDock(),
  look: () => windowLook(),
  showAgentWindow: () => deckRouting.deckLeft(),
});
const deckRouting = new DeckRouting({
  deck: {
    isPaired: () => deck.isPaired(),
    openedFromMenu: () => deck.openedFromMenu(),
    askedToUseDeck: () => deck.askedToUseDeck(),
    show: () => {
      if (isMac) void app.dock?.show();
      deck.window.show();
    },
    close: () => {
      deck.window.destroy();
      syncDock();
    },
  },
  agentWindow: {
    show: () => showWindow(),
    setPairingRequested: (requested) => {
      // Called when the deck leaves: its devices list shows then, not the websites.
      pairingRequested = requested;
      websitesRequested = false;
      publishState();
    },
    hideIfServingPairing: () => {
      if (windowOnScreen() && showsPairing(viewState())) window?.hide();
    },
  },
  devices: () => host.config().devices,
  isQuitting: () => quitting,
});
const websites = new WebsiteWindow({
  control: () => host.running?.websites ?? null,
  closePin: () => {
    if (host.websitePin()) host.running?.closePairing();
  },
  bringForward: () => showWindow(),
  message: (options) => {
    const parent = dialogParent(window);
    return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  },
  chooseFolder: async () => {
    const options = { title: isMac ? 'Choose a Project Folder' : 'Choose a project folder', buttonLabel: 'Choose', properties: ['openDirectory' as const] };
    const parent = dialogParent(window);
    const { canceled, filePaths } = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return canceled ? null : (filePaths[0] ?? null);
  },
  changed: () => publishState(),
});

function viewState(): ViewState {
  const config = host.config();
  return {
    platform,
    version: app.getVersion(),
    computerName: config.name,
    agent: host.agentStatus(),
    devices: host.devices(),
    activity: host.recentActivity(),
    grants: host.openGrants(),
    cliPath,
    startAtSignIn: isStartAtSignInEnabled(platform),
    commandRunner: commandRunner(platform, config),
    needsAccessibility,
    pairingRequested,
    transfers: host.transferRows(),
    receivers: host.receivers(),
    receiveDir: host.receiveDirView(),
    websites: host.websites(),
    websitePin: host.websitePin(),
    connectedBrowsers: [...(host.running?.connectedDeviceIds() ?? [])],
    websitesRequested,
  };
}

function publishState(options: { updateTray?: boolean } = {}): void {
  transfersPublish.ranAnyway();
  const state = viewState();
  if (pairingRequested && state.devices.length === 0) pairingRequested = false;
  if (syncPairingWindow(state)) return;
  const webContents = window?.webContents;
  if (webContents && !webContents.isDestroyed()) webContents.send(IPC.state, state);
  if (options.updateTray !== false) tray?.update(state);
}

/** A visible, non-minimized, live window suitable as a modal sheet or menu parent. */
function dialogParent(win: BrowserWindow | null): BrowserWindow | undefined {
  return win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() ? win : undefined;
}

function windowOnScreen(): boolean {
  return dialogParent(window) !== undefined;
}

function pairingControl(agent: RunningAgent): PairingControl {
  return { isOpen: () => (agent.pairingWindow() ?? { site: '' }).site === undefined, open: () => void agent.openPairing(), close: () => agent.closePairing() };
}

/** Returns true when it changed the pairing window; the agent's event then publishes the new state. */
function syncPairingWindow(state: ViewState): boolean {
  const agent = host.running;
  // The PIN for a website works only while it is on screen, like the one for a phone.
  if (state.websitePin && !(windowOnScreen() && showsWebsites(state))) {
    try {
      agent?.closePairing();
    } catch (err) {
      // The agent closes it when it runs out anyway.
      console.error(`Could not take back the PIN for a website: ${(err as Error).message}`);
    }
    return host.websitePin() === null;
  }
  return agent ? pairingSync.sync(pairingControl(agent), windowOnScreen(), showsPairing(state)) : false;
}

function openPairingAgain(): void {
  const agent = host.running;
  if (agent) pairingSync.openAgain(pairingControl(agent), windowOnScreen());
}

function checkAccessibility(): void {
  needsAccessibility = isMac && !systemPreferences.isTrustedAccessibilityClient(false);
}

function windowLook(): WindowLook {
  return nativeTheme.shouldUseDarkColors ? WINDOW_LOOK.dark : WINDOW_LOOK.light;
}

/** Windows: the window buttons stand in the header, on its paper, above its line. */
function titleBarOverlay(): { color: string; symbolColor: string; height: number } {
  const { paper, ink } = windowLook();
  return { color: paper, symbolColor: ink, height: HEADER_HEIGHT - 1 };
}

function revealWindow(target: BrowserWindow): void {
  if (target.isDestroyed() || quitting) return;
  if (isMac) void app.dock?.show();
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
}

function createWindow(): BrowserWindow {
  windowReadyToShow = false;
  pendingShow = false;
  const created = new BrowserWindow({
    width: 760,
    height: 600,
    minWidth: 680,
    minHeight: 500,
    show: false,
    title: 'AuthDeck Agent',
    backgroundColor: windowLook().paper,
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 20, y: 20 } } : {}),
    // Linux keeps the frame of its window manager.
    ...(isWindows ? { titleBarStyle: 'hidden' as const, titleBarOverlay: titleBarOverlay() } : {}),
    icon: windowIcon,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  created.webContents.on('will-navigate', (event) => event.preventDefault());
  // Only for the field that takes an address; everything else asks for its own menu (openMenu).
  created.webContents.on('context-menu', (_event, params) => {
    const items = textMenuItems(params, isMac);
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window: created, x: params.x, y: params.y });
  });
  created.once('ready-to-show', () => {
    if (window !== created || created.isDestroyed()) return;
    windowReadyToShow = true;
    if (!pendingShow || quitting) return;
    pendingShow = false;
    revealWindow(created);
  });
  created.on('focus', () => {
    checkAccessibility();
    host.refreshAddresses();
    publishState();
    // The command may have been removed or replaced from a terminal meanwhile.
    void readCliPath();
  });
  // Hiding the window closes pairing; showing the pairing view again opens a new one.
  created.on('show', () => publishState());
  created.on('hide', () => publishState());
  created.on('minimize', () => publishState());
  created.on('restore', () => publishState());
  created.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    created.hide();
    syncDock();
  });
  created.on('closed', () => {
    if (window === created) {
      window = null;
      windowReadyToShow = false;
      pendingShow = false;
    }
  });
  void created.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  return created;
}

function showWindow(): void {
  // Tray clicks, second launches and dock clicks can still arrive while the app shuts down.
  if (quitting) return;
  if (!window || window.isDestroyed()) window = createWindow();
  const shown = window;
  if (isMac) void app.dock?.show();
  if (!windowReadyToShow) {
    pendingShow = true;
    return;
  }
  pendingShow = false;
  revealWindow(shown);
}

/** macOS: the Dock icon shows while the agent window or the deck is on screen. */
function syncDock(): void {
  if (!isMac) return;
  if (windowOnScreen() || deck.window.isVisible()) void app.dock?.show();
  else app.dock?.hide();
}

/** Starts the agent; a deck paired before starts too, hidden, so it answers env requests at once. */
async function startAgent(): Promise<void> {
  await host.start();
  if (host.running && deck.isPaired()) deck.window.ensure();
}

function showPairing(): void {
  pairingRequested = true;
  websitesRequested = false;
  publishState();
  showWindow();
}

function quit(): void {
  quitting = true;
  app.quit();
}

function changeStartAtSignIn(enabled: boolean): void {
  setStartAtSignIn(platform, enabled);
  publishState();
}

async function confirmUnpair(deviceId: string): Promise<void> {
  const device = host.devices().find((d) => d.deviceId === deviceId);
  const agent = host.running;
  if (!device || !agent) return;
  const options = {
    type: 'warning' as const,
    buttons: ['Unpair', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Unpair ${device.deviceName}?`,
    detail: 'It disconnects now and needs the PIN to connect again.',
  };
  const parent = dialogParent(window);
  const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  if (response !== 0) return;
  let revoked: boolean;
  try {
    // Revoke before writing the unpaired mark so a failed revoke never leaves a stale mark;
    // the revoke's event closes the deck window synchronously (deckRouting).
    revoked = agent.revokeDevice(deviceId);
  } catch (err) {
    await showError(`Could not unpair ${device.deviceName}`, `${(err as Error).message}\n\nIt is still paired. Try again in a moment.`);
    publishState();
    return;
  }
  if (revoked && isComputerDeck(device)) {
    try {
      // Marked right after revoke succeeds, so Open Deck won't pair it again, even after a restart.
      deck.unpairedHere();
    } catch (err) {
      console.error(`Could not record deck unpairing: ${(err as Error).message}`);
    }
  }
  publishState();
}

/** Reset deck, from the deck's row: confirms, resets, and says so if it couldn't. */
async function confirmResetDeck(): Promise<void> {
  try {
    await deck.reset(dialogParent(window) ?? null);
  } catch (err) {
    await showError('Could not reset the deck', `${(err as Error).message}\n\nTry again in a moment.`);
  }
  syncDock();
  publishState();
}

function chooseCommandRunner(anchor: AnchorRect): void {
  const agent = host.running;
  const runner = commandRunner(platform, host.config());
  if (!window || window.isDestroyed() || !agent || !runner) return;
  const items: MenuItemConstructorOptions[] = runner.choices.map((choice) => ({
    label: choice.label,
    type: 'radio',
    checked: choice.value === runner.current,
    click: () => {
      applyCommandRunner(agent, platform, choice.value);
      publishState();
    },
  }));
  Menu.buildFromTemplate(items).popup({ window, x: Math.round(anchor.left), y: Math.round(anchor.bottom) });
}

async function readCliPath(): Promise<void> {
  if (!cli) return;
  try {
    cliPath = await cliPathState(cli, cliSystem);
  } catch (err) {
    console.error(`Could not tell whether the authdeck command is on the PATH: ${(err as Error).message}`);
    cliPath = null;
  }
  publishState();
}

async function showError(message: string, detail: string): Promise<void> {
  const options = { type: 'error' as const, message, detail };
  const parent = dialogParent(window);
  if (parent) await dialog.showMessageBox(parent, options);
  else await dialog.showMessageBox(options);
}

async function changeCliPath(change: typeof installCli, failure: string): Promise<void> {
  if (!cli) return;
  try {
    await change(cli, cliSystem);
  } catch (err) {
    if (!(err instanceof CliPathCancelled)) {
      const detail = err instanceof CliPathError ? `${err.message}\n\n${err.hint}` : `${(err as Error).message}\n\nTry again in a moment.`;
      await showError(failure, detail);
    }
  }
  await readCliPath();
}

/** macOS menus use title case; Windows and Linux menus use sentence case. */
const CLI_MENU = {
  macos: { install: 'Put the authdeck Command on Your PATH', fix: 'Point It at This Copy of AuthDeck Agent', remove: 'Remove It from Your PATH' },
  other: { install: 'Put the authdeck command on your PATH', fix: 'Point it at this copy of AuthDeck Agent', remove: 'Remove it from your PATH' },
};

function cliPathMenu(state: CliPathState): MenuItemConstructorOptions[] {
  const labels = isMac ? CLI_MENU.macos : CLI_MENU.other;
  const install = (label: string): MenuItemConstructorOptions => ({ label, click: () => void changeCliPath(installCli, 'Could not put the authdeck command on your PATH') });
  const remove: MenuItemConstructorOptions = { label: labels.remove, click: () => void changeCliPath(removeCli, 'Could not remove the authdeck command') };
  const note = (label: string): MenuItemConstructorOptions => ({ label: escapeMenuLabel(label, isMac), enabled: false });
  switch (state.state) {
    case 'absent':
      return [install(labels.install)];
    case 'installed':
      return state.onPath
        ? [note(`On your PATH: ${state.location}`), remove]
        : [note(`In ${path.dirname(state.location)}, which isn't on your PATH yet.`), note('Sign out and in again, or add it in your shell profile.'), remove];
    case 'stale':
      return [note(`${state.location} runs another copy of AuthDeck Agent.`), install(labels.fix), remove];
    case 'taken':
      return [note(`${state.location} belongs to another program.`), note('Remove or rename it, then try again.')];
  }
}

function openSettings(anchor: AnchorRect): void {
  const receiveDir = host.receiveDirView();
  if (!window || window.isDestroyed() || !receiveDir) return;
  const items = settingsMenuItems(receiveDir, isMac, {
    chooseReceiveDir: () =>
      void sending.chooseReceiveDir().catch((err: unknown) => {
        console.error(`File transfer: chooseReceiveDir failed: ${(err as Error).message}`);
      }),
    quit: platform === 'linux' ? quit : undefined,
  });
  Menu.buildFromTemplate(items).popup({ window, x: Math.round(anchor.left), y: Math.round(anchor.bottom) });
}

function openMenu(target: MenuTarget, at: MenuPoint): void {
  if (!window || window.isDestroyed()) return;
  const failed = (what: string) => (err: unknown) => console.error(`${what} failed: ${(err as Error).message}`);
  const items = windowMenuItems(target, viewState(), {
    sendFiles: (deviceId) => void sending.pickAndSend(deviceId).catch(failed('File transfer: pickAndSend')),
    unpair: (deviceId) => void confirmUnpair(deviceId).catch(failed('Unpairing')),
    pairAnother: showPairing,
    openDeck: () => deckRouting.openFromAgentWindow(),
    resetDeck: () => void confirmResetDeck().catch(failed('Resetting the deck')),
    cancelTransfer: (rowId) => void sending.cancel(rowId).catch(failed('File transfer: cancel')),
    showReceived: (rowId) => void sending.showReceived(rowId).catch(failed('File transfer: showReceived')),
    showWebsitePin: (origin) => websites.showPin(origin),
    removeWebsite: (origin) => void websites.remove(origin).catch(failed('Taking a website away')),
    addFolder: () => void websites.addFolder().catch(failed('Adding a folder')),
  });
  if (items.length > 0) Menu.buildFromTemplate(items).popup({ window, x: Math.round(at.x), y: Math.round(at.y) });
}

function chooseCliPath(anchor: AnchorRect): void {
  if (!window || window.isDestroyed() || !cliPath) return;
  Menu.buildFromTemplate(cliPathMenu(cliPath)).popup({ window, x: Math.round(anchor.left), y: Math.round(anchor.bottom) });
}

function isFromAgentWindow(event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>): boolean {
  return !!window && !window.isDestroyed() && event.sender === window.webContents && !!event.senderFrame && event.senderFrame === window.webContents.mainFrame;
}

function isNonEmptyId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_IPC_ID_LENGTH;
}

/** What a person typed; an empty line gets an answer too. */
function isShortText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_TYPED_LENGTH;
}

function isAnchorRect(value: unknown): value is AnchorRect {
  if (typeof value !== 'object' || value === null) return false;
  const { left, bottom } = value as { left?: unknown; bottom?: unknown };
  return typeof left === 'number' && Number.isFinite(left) && typeof bottom === 'number' && Number.isFinite(bottom);
}

function isMenuPoint(value: unknown): value is MenuPoint {
  if (typeof value !== 'object' || value === null) return false;
  const { x, y } = value as { x?: unknown; y?: unknown };
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y);
}

function isMenuTarget(value: unknown): value is MenuTarget {
  if (typeof value !== 'object' || value === null) return false;
  const { deviceId, rowId, site } = value as { deviceId?: unknown; rowId?: unknown; site?: unknown };
  return [deviceId, rowId, site].every((id) => id === undefined || isNonEmptyId(id));
}

/** Hears a request of the agent window's page, and of no other page or frame. */
function onAgentWindow(channel: string, handle: (...args: unknown[]) => void): void {
  ipcMain.on(channel, (event, ...args: unknown[]) => {
    if (isFromAgentWindow(event)) handle(...args);
  });
}

function registerIpc(): void {
  const on = onAgentWindow;
  on(IPC.ready, () => publishState());
  on(IPC.openPairing, () => openPairingAgain());
  on(IPC.copyAddress, () => {
    const status = host.agentStatus();
    if (status.state === 'running' && status.hosts[0]) {
      void clipboard.writeText(`${status.hosts[0]}:${status.port}`).catch((err: unknown) => {
        console.error(`Could not copy address to clipboard: ${(err as Error).message}`);
      });
    }
  });
  on(IPC.unpair, (deviceId) => {
    if (isNonEmptyId(deviceId)) {
      void confirmUnpair(deviceId).catch((err: unknown) => {
        console.error(`Could not unpair device: ${(err as Error).message}`);
      });
    }
  });
  on(IPC.setPairingRequested, (requested) => {
    if (typeof requested !== 'boolean') return;
    pairingRequested = requested;
    publishState();
  });
  on(IPC.setStartAtSignIn, (enabled) => {
    if (typeof enabled === 'boolean') changeStartAtSignIn(enabled);
  });
  on(IPC.chooseCommandRunner, (anchor) => {
    if (isAnchorRect(anchor)) chooseCommandRunner(anchor);
  });
  on(IPC.openAccessibilitySettings, () => {
    void shell.openExternal(ACCESSIBILITY_SETTINGS_URL).catch((err: unknown) => {
      console.error(`Could not open Accessibility settings: ${(err as Error).message}`);
    });
  });
  on(IPC.retryStart, () => {
    void startAgent().catch((err: unknown) => {
      console.error(`Could not start agent: ${(err as Error).message}`);
    });
  });
  on(IPC.openDeck, () => deckRouting.openFromAgentWindow());
  on(IPC.resetDeck, () => {
    void confirmResetDeck().catch((err: unknown) => {
      console.error(`Could not reset deck: ${(err as Error).message}`);
    });
  });
  on(IPC.endGrant, (grantId) => {
    if (isNonEmptyId(grantId)) host.endGrant(grantId);
  });
  on(IPC.endAllGrants, () => host.endAllGrants('ended-on-computer'));
  on(IPC.chooseCliPath, (anchor) => {
    if (isAnchorRect(anchor)) chooseCliPath(anchor);
  });
  on(IPC.openSettings, (anchor) => {
    if (isAnchorRect(anchor)) openSettings(anchor);
  });
  on(IPC.openMenu, (target, at) => {
    if (isMenuTarget(target) && isMenuPoint(at)) openMenu(target, at);
  });
  registerTransferIpc(ipcMain, {
    sending,
    isFromAgentWindow,
    isAbsolute: (file) => path.isAbsolute(file),
    log: (line) => console.error(line),
  });
}

/** Electron's side of sending files: dialogs, the device menu and the shell. */
const sendingUi: SendingUi = {
  async pickFiles() {
    const options = { title: isMac ? 'Send Files' : 'Send files', buttonLabel: 'Send', properties: ['openFile' as const, 'multiSelections' as const] };
    const parent = dialogParent(window);
    const { canceled, filePaths } = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return canceled ? [] : filePaths;
  },
  async pickFolder(current) {
    const options = { title: isMac ? 'Save Received Files To' : 'Save received files to', defaultPath: current, buttonLabel: 'Choose', properties: ['openDirectory' as const, 'createDirectory' as const] };
    const parent = dialogParent(window);
    const { canceled, filePaths } = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return canceled ? null : (filePaths[0] ?? null);
  },
  chooseReceiver: (receivers, fileCount) => chooseReceiverFromMenu(receivers, fileCount),
  showError,
  showItemInFolder: (file) => shell.showItemInFolder(file),
};

const sending = new FileSending({
  agent: () => host.running,
  receivers: () => host.receivers(),
  receiveDir: () => host.receiveDir(),
  cancelIds: (rowId) => host.transferCancelIds(rowId),
  saved: (rowId) => host.savedFile(rowId),
  ui: sendingUi,
  files: diskFiles,
  changed: () => publishState(),
  agentHome: () => home,
  log: (line) => console.error(line),
});

/** The small menu a drop or Send files… opens when several devices can receive. */
function chooseReceiverFromMenu(receivers: ReceiverView[], fileCount: number): Promise<ReceiverView | null> {
  return new Promise((resolve) => {
    const files = fileCount === 1 ? (isMac ? '1 File' : '1 file') : `${fileCount} ${isMac ? 'Files' : 'files'}`;
    const items: MenuItemConstructorOptions[] = [
      { label: `Send ${files} to`, enabled: false },
      { type: 'separator' },
      ...receivers.map((receiver): MenuItemConstructorOptions => {
        const name = escapeMenuLabel(receiver.deviceName, isMac);
        return {
          label: receiver.connected ? name : `${name} (${isMac ? 'Offline' : 'offline'})`,
          click: () => resolve(receiver),
        };
      }),
    ];
    const menu = Menu.buildFromTemplate(items);
    const closed = () => setTimeout(() => resolve(null), MENU_CLICK_GRACE_MS);
    const parent = dialogParent(window);
    if (parent) menu.popup({ window: parent, callback: closed });
    else menu.popup({ callback: closed });
  });
}

/** A finished transfer's notification; a received file's opens its folder when clicked. */
function showTransferNotice(notice: TransferNotice): void {
  if (!Notification.isSupported()) return;
  const shown = new Notification(notificationOptions(notice, process.platform, windowIcon));
  liveNotifications.add(shown);
  const release = () => {
    liveNotifications.delete(shown);
  };
  const rowId = notice.showRowId;
  shown.on('click', () => {
    release();
    if (rowId) {
      void sending.showReceived(rowId).catch((err: unknown) => {
        console.error(`File transfer: showReceived failed: ${(err as Error).message}`);
      });
    }
  });
  shown.on('close', release);
  shown.on('failed', release);
  try {
    shown.show();
  } catch (err) {
    release();
    console.error(`Could not show transfer notification: ${(err as Error).message}`);
  }
}

/** Windows: whether the taskbar is dark, which a person sets apart from the colours of windows. */
function barIsDark(): boolean {
  return nativeTheme.shouldUseDarkColorsForSystemIntegratedUI;
}

function chooseEditor(number: number, anchor: AnchorRect): void {
  const view = host.websites();
  const folder = view?.folders.find((f) => f.number === number);
  if (!window || !view || !folder) return;
  const items: MenuItemConstructorOptions[] = view.editors.map((editor, index) => ({
    label: editor.name,
    type: 'radio',
    checked: folder.editorId === undefined ? index === 0 : editor.id === folder.editorId,
    click: () => websites.setEditor(number, editor.id),
  }));
  Menu.buildFromTemplate(items).popup({ window, x: Math.round(anchor.left), y: Math.round(anchor.bottom) });
}

function registerWebsiteIpc(): void {
  onAgentWindow(IPC.setWebsitesRequested, (requested) => {
    if (typeof requested !== 'boolean') return;
    websitesRequested = requested;
    publishState();
  });
  ipcMain.handle(IPC.licences, (event) => (isFromAgentWindow(event) ? readLicences(licencesPath(app.isPackaged, process.resourcesPath, __dirname)) : null));
  ipcMain.handle(IPC.addWebsite, (event, address: unknown) => (isFromAgentWindow(event) && isShortText(address) ? websites.add(address) : null));
  onAgentWindow(IPC.removeWebsite, (origin) => {
    if (isShortText(origin)) void websites.remove(origin);
  });
  onAgentWindow(IPC.removeBrowser, (deviceId) => {
    if (isNonEmptyId(deviceId)) void websites.removeBrowser(deviceId);
  });
  onAgentWindow(IPC.showWebsitePin, (origin) => {
    if (origin === null || isShortText(origin)) websites.showPin(origin);
  });
  onAgentWindow(IPC.addProjectFolder, () => void websites.addFolder());
  onAgentWindow(IPC.removeProjectFolder, (number) => {
    if (typeof number === 'number') websites.removeFolder(number);
  });
  onAgentWindow(IPC.chooseEditor, (number, anchor) => {
    if (typeof number === 'number' && isAnchorRect(anchor)) chooseEditor(number, anchor);
  });
  onAgentWindow(IPC.setAskFirst, (keyId, asks) => {
    if (isNonEmptyId(keyId) && typeof asks === 'boolean') websites.setAskFirst(keyId, asks);
  });
}

function setApplicationMenu(): void {
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.on('activate', () => showWindow());
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', (event) => {
    event.preventDefault();
    // A second app.quit() from here is ignored on some quit paths (SIGTERM), so exit directly.
    void Promise.allSettled([host.stop(), deck.clearClipboardOnQuit()]).finally(() => app.exit(0));
  });
  nativeTheme.on('updated', () => {
    tray?.lieOn(barIsDark());
    if (!window || window.isDestroyed()) return;
    window.setBackgroundColor(windowLook().paper);
    if (isWindows) window.setTitleBarOverlay(titleBarOverlay());
  });

  void app.whenReady().then(() => {
    setApplicationMenu();
    registerIpc();
    deck.registerIpc(ipcMain);
    registerWebsiteIpc();
    checkAccessibility();
    tray = new AgentTray(resources, platform, {
      open: showWindow,
      openDeck: () => deckRouting.openFromMenu(),
      pair: showPairing,
      setStartAtSignIn: changeStartAtSignIn,
      endGrants: () => host.endAllGrants('ended-on-computer'),
      sendFiles: (deviceId) =>
        void sending.pickAndSend(deviceId).catch((err: unknown) => {
          console.error(`File transfer: pickAndSend failed: ${(err as Error).message}`);
        }),
      quit,
    }, barIsDark());
    endGrantsOnLockAndSleep(powerMonitor, (reason) => host.endAllGrants(reason));
    // The same events that end grants end the deck's unlock.
    powerMonitor.on('lock-screen', () => deck.relockFromSystem());
    powerMonitor.on('suspend', () => deck.relockFromSystem());
    if (startedHidden(platform)) {
      // Loaded but not shown, so opening it from the tray is instant.
      window = createWindow();
      if (isMac) app.dock?.hide();
    } else {
      showWindow();
    }
    void startAgent();
    if (cli) {
      void refreshCli(cli, cliSystem)
        .catch((err: unknown) => console.error(`Could not update the authdeck command on the PATH: ${(err as Error).message}`))
        .finally(() => void readCliPath());
    }
  });
}

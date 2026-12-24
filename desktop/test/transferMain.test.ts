/**
 * End-to-end main-process and renderer regression tests (bugs 1-4, 6-7, 9-10):
 * - IPC sender/frame and payload validation on all 24 non-transfer Agent window channels
 * - clipboard.writeText and void sending.* rejection handling
 * - showWindow() ready-to-show state machine (never hangs, no duplicate listeners)
 * - dialogParent() hidden/minimized/destroyed window safety + Menu.popup destroyed guard
 * - confirmUnpair() does not leave a stale deck/unpaired mark when agent.revokeDevice() throws
 * - transfer Notification retention + cleanup on click, close, and failed
 * - transfer.progress skips tray menu rebuilds
 * - non-macOS & escaping in main.ts menus (chooseReceiverFromMenu, cliPathMenu)
 * - renderer.ts dragover dropEffect checks state.receiveDir !== null
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { build, buildSync, type Plugin } from 'esbuild';
import type { MenuItemConstructorOptions } from 'electron';
import type { AgentOptions, RunningAgent } from '../../agent/src/agent.ts';
import type { AgentEvent } from '../../agent/src/events.ts';
import { IPC, type CliPathState, type Platform, type ViewState } from '../src/shared/state.ts';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-main-test-'));
after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

const resolveDir = path.resolve(import.meta.dirname, '..');

async function bundleMain(): Promise<string> {
  const interceptPlugin: Plugin = {
    name: 'test-intercept',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /agent\/src\/agent$/ }, () => ({ path: '__test_agent__', external: true }));
      pluginBuild.onResolve({ filter: /agent\/src\/host$/ }, () => ({ path: '__test_host__', external: true }));
      pluginBuild.onResolve({ filter: /^\.\/cliPathSystem$/ }, () => ({ path: '__test_cli_system__', external: true }));
    },
  };
  const bundled = await build({
    entryPoints: ['src/main/main.ts'],
    absWorkingDir: resolveDir,
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    plugins: [interceptPlugin],
  });
  return bundled.outputFiles[0]!.text;
}

const mainBundlePromise = bundleMain();

class FakeWebContents extends EventEmitter {
  readonly mainFrame = { id: 'main-frame' };
  readonly sent: { channel: string; args: unknown[] }[] = [];
  loading = true;
  destroyed = false;
  setWindowOpenHandler(): void {}
  isLoading(): boolean {
    return this.loading;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  send(channel: string, ...args: unknown[]): void {
    this.sent.push({ channel, args });
  }
}

class FakeBrowserWindow extends EventEmitter {
  readonly webContents = new FakeWebContents();
  visible = false;
  minimized = false;
  destroyed = false;
  showCalls = 0;
  focusCalls = 0;
  restoreCalls = 0;
  backgroundColors: string[] = [];

  async loadFile(): Promise<void> {}
  async loadURL(): Promise<void> {}
  isDestroyed(): boolean {
    return this.destroyed;
  }
  isVisible(): boolean {
    return this.visible;
  }
  isMinimized(): boolean {
    return this.minimized;
  }
  show(): void {
    this.visible = true;
    this.showCalls++;
    this.emit('show');
  }
  hide(): void {
    this.visible = false;
    this.emit('hide');
  }
  focus(): void {
    this.focusCalls++;
  }
  restore(): void {
    this.minimized = false;
    this.restoreCalls++;
    this.emit('restore');
  }
  destroy(): void {
    this.destroyed = true;
    this.webContents.destroyed = true;
    this.emit('closed');
  }
  setBackgroundColor(color: string): void {
    this.backgroundColors.push(color);
  }
  overlays: unknown[] = [];
  setTitleBarOverlay(overlay: unknown): void {
    this.overlays.push(overlay);
  }
  setContentProtection(): void {}
}

class FakeNotification extends EventEmitter {
  static supported = true;
  static instances: FakeNotification[] = [];
  static isSupported(): boolean {
    return FakeNotification.supported;
  }
  readonly options: unknown;
  shown = 0;
  constructor(options: unknown) {
    super();
    this.options = options;
    FakeNotification.instances.push(this);
  }
  show(): void {
    this.shown++;
  }
}

/** A phone seen just now with an app that takes files. */
const DEVICES_THAT_RECEIVE = [{ deviceId: 'pixel', deviceName: 'Pixel 8', form: 'phone', linkKey: 'k1', pairedAt: '2026-01-01T00:00:00.000Z', lastSeenAt: new Date().toISOString() }];

const SITE = 'https://groundwork.test';

/** The websites of a running agent: one is on the list, and what is asked for is written down. */
function websiteStandIn(calls: unknown[][]) {
  const note = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
  const view = () => ({
    websites: [{ origin: SITE, browsers: [{ deviceId: 'web:1', name: 'Chrome', pairedAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z' }], phoneKeys: 0 }],
    asked: [],
    folders: [{ number: 3, name: 'garden', path: '/code/garden' }],
    editors: [{ id: 'code', name: 'Visual Studio Code' }, { id: 'zed', name: 'Zed' }],
    commandKeys: [],
  });
  return { view, add: note('add'), remove: note('remove'), removeBrowser: note('removeBrowser'), showPin: note('showPin'), addFolder: async (folder: string) => note('addFolder')(folder), removeFolder: note('removeFolder'), setEditor: note('setEditor'), setAskFirst: note('setAskFirst') };
}

interface MainHarnessOptions {
  platform?: Platform;
  startedHidden?: boolean;
  config?: Record<string, unknown>;
  cliPath?: CliPathState | null;
  revokeError?: Error;
  clipboardWriteError?: Error;
  openDialogError?: Error;
  openDialogPaths?: string[];
  messageBoxResponse?: number;
}

async function bootMain(options: MainHarnessOptions = {}) {
  const platform = options.platform ?? 'macos';
  const home = fs.mkdtempSync(path.join(tempRoot, 'home-'));
  const receiveDir = path.join(home, 'Received');
  fs.mkdirSync(receiveDir, { recursive: true });
  const config = {
    port: 7142,
    name: 'Test Computer',
    terminal: 'Terminal',
    shell: 'cmd',
    receiveDir,
    devices: [
      {
        deviceId: 'pixel',
        deviceName: 'Pixel 8',
        form: 'phone',
        linkKey: 'k1',
        pairedAt: '2026-01-01T00:00:00.000Z',
        lastSeenAt: new Date().toISOString(),
      },
      {
        deviceId: 'deck-1',
        deviceName: 'Test Computer',
        form: 'computer',
        linkKey: 'k2',
        pairedAt: '2026-01-01T00:00:00.000Z',
        lastSeenAt: new Date().toISOString(),
      },
    ],
    ...(options.config ?? {}),
  };
  fs.writeFileSync(path.join(home, 'agent.json'), JSON.stringify(config));

  const appEvents = new EventEmitter();
  const ipcListeners = new Map<string, (event: unknown, ...args: unknown[]) => void>();
  const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const agentWindows: FakeBrowserWindow[] = [];
  const deckWindows: { window: FakeBrowserWindow; opts: Record<string, unknown> }[] = [];
  const trayMenus: MenuItemConstructorOptions[][] = [];
  const popupCalls: { template: MenuItemConstructorOptions[]; opts: unknown }[] = [];
  const messageBoxCalls: { parent: unknown; options: unknown }[] = [];
  const openDialogCalls: { parent: unknown; options: unknown }[] = [];
  const clipboardWrites: string[] = [];
  const openExternalCalls: string[] = [];
  const showInFolderCalls: string[] = [];
  const loginItemSettingsCalls: unknown[] = [];
  const errors: string[] = [];
  let traySetContextMenuCalls = 0;

  FakeNotification.instances = [];
  FakeNotification.supported = true;

  let readyResolve!: () => void;
  const readyPromise = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });

  class TestBrowserWindow extends FakeBrowserWindow {
    constructor(opts?: { title?: string }) {
      super();
      if (opts?.title === 'AuthDeck Agent') agentWindows.push(this);
      else deckWindows.push({ window: this, opts: { ...opts } });
    }
  }

  class FakeTray {
    setToolTip(): void {}
    setContextMenu(menu: { template: MenuItemConstructorOptions[] }): void {
      traySetContextMenuCalls++;
      trayMenus.push(menu.template);
    }
    on(): void {}
  }

  const electronStub = {
    BrowserWindow: TestBrowserWindow,
    Tray: FakeTray,
    Notification: FakeNotification,
    Menu: {
      setApplicationMenu: () => {},
      buildFromTemplate: (template: MenuItemConstructorOptions[]) => ({
        template,
        popup: (opts: unknown) => {
          popupCalls.push({ template, opts });
        },
      }),
    },
    nativeImage: {
      createFromPath: () => ({ setTemplateImage: () => {} }),
    },
    app: {
      getName: () => 'AuthDeck Agent',
      getVersion: () => '0.5.0',
      requestSingleInstanceLock: () => true,
      quit: () => {},
      exit: () => {},
      whenReady: () => readyPromise,
      on: (event: string, listener: (...args: unknown[]) => void) => appEvents.on(event, listener),
      commandLine: { appendSwitch: () => {} },
      dock: { show: async () => {}, hide: () => {} },
      getLoginItemSettings: () => ({ openAtLogin: false, wasOpenedAtLogin: options.startedHidden === true }),
      setLoginItemSettings: (settings: unknown) => loginItemSettingsCalls.push(settings),
    },
    clipboard: {
      readText: async () => '',
      writeText: async (text: string) => {
        clipboardWrites.push(text);
        if (options.clipboardWriteError) throw options.clipboardWriteError;
      },
      clear: () => {},
    },
    dialog: {
      showMessageBox: async (parentOrOptions: unknown, maybeOptions?: unknown) => {
        if (maybeOptions !== undefined) messageBoxCalls.push({ parent: parentOrOptions, options: maybeOptions });
        else messageBoxCalls.push({ parent: undefined, options: parentOrOptions });
        return { response: options.messageBoxResponse ?? 0 };
      },
      showOpenDialog: async (parentOrOptions: unknown, maybeOptions?: unknown) => {
        if (maybeOptions !== undefined) openDialogCalls.push({ parent: parentOrOptions, options: maybeOptions });
        else openDialogCalls.push({ parent: undefined, options: parentOrOptions });
        if (options.openDialogError) throw options.openDialogError;
        const paths = options.openDialogPaths ?? [];
        return { canceled: paths.length === 0, filePaths: paths };
      },
    },
    ipcMain: {
      on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => ipcListeners.set(channel, listener),
      handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => ipcHandlers.set(channel, listener),
    },
    nativeTheme: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    protocol: { registerSchemesAsPrivileged: () => {} },
    shell: {
      openExternal: async (url: string) => {
        openExternalCalls.push(url);
      },
      showItemInFolder: (file: string) => {
        showInFolderCalls.push(file);
      },
    },
    systemPreferences: {
      isTrustedAccessibilityClient: () => true,
      canPromptTouchID: () => false,
    },
    safeStorage: {
      isAsyncEncryptionAvailable: async () => false,
      getSelectedStorageBackend: () => '',
    },
    session: {
      fromPartition: () => ({
        protocol: {
          isProtocolHandled: () => true,
          handle: () => {},
        },
        setPermissionRequestHandler: () => {},
        setPermissionCheckHandler: () => {},
        setDevicePermissionHandler: () => {},
        on: () => {},
        clearStorageData: async () => {},
      }),
    },
    net: {
      fetch: async () => new Response(''),
    },
  };

  let emitAgentEvent!: (event: AgentEvent) => void;
  const agentCalls = {
    openPairing: 0,
    revokeDevice: [] as string[],
    endGrant: [] as string[],
    endAllGrants: [] as string[],
    offerToDevice: [] as { deviceId: string; file: string }[],
    setReceiveDir: [] as string[],
    setTerminal: [] as string[],
    setShell: [] as string[],
    startCount: 0,
    websites: [] as unknown[][],
  };

  const fakeAgent: RunningAgent = {
    port: 7142,
    transferPort: 47475,
    stop: async () => {},
    openPairing: () => {
      agentCalls.openPairing++;
      return { pin: '123456', pairSecret: 'sec', closesAt: Date.now() + 60_000 };
    },
    closePairing: () => {},
    pairingWindow: () => null,
    revokeDevice: (deviceId: string) => {
      agentCalls.revokeDevice.push(deviceId);
      if (options.revokeError) throw options.revokeError;
      emitAgentEvent({ type: 'device.revoked', deviceId });
      return true;
    },
    connectedDeviceIds: () => new Set(['pixel']),
    setTerminal: (t) => agentCalls.setTerminal.push(t),
    setShell: (s) => agentCalls.setShell.push(s),
    setTeamFolder: () => {},
    env: {
      grants: () => [],
      endGrant: (id) => {
        agentCalls.endGrant.push(id);
        return true;
      },
      endAllGrants: (reason) => {
        agentCalls.endAllGrants.push(reason);
      },
    },
    offerToDevice: async (deviceId, file) => {
      agentCalls.offerToDevice.push({ deviceId, file });
      return { offerId: 'o1', name: path.basename(file), size: 1 };
    },
    cancelTransfer: async () => true,
    websites: websiteStandIn(agentCalls.websites) as RunningAgent['websites'],
    setReceiveDir: (folder) => agentCalls.setReceiveDir.push(folder),
  };

  const agentStub = {
    startAgent: async (opts: AgentOptions) => {
      agentCalls.startCount++;
      emitAgentEvent = opts.onEvent!;
      emitAgentEvent({ type: 'listening', port: 7142, hosts: ['192.168.1.50'] });
      return fakeAgent;
    },
  };

  const hostStub = {
    currentPlatform: () => platform,
  };

  const cliSystemStub = {
    cliLayout: () =>
      options.cliPath
        ? {
            platform,
            name: 'authdeck',
            scriptFile: '/app/authdeck.cjs',
            cliDir: options.cliPath.location,
            home,
            executable: '/app/authdeck',
            appImage: false,
            dataDir: home,
            envPath: options.cliPath.location,
          }
        : null,
    cliSystem: {
      files: {
        exists: () => true,
        readLink: () => null,
        readText: () => null,
        writeExecutable: () => {},
        symlink: () => {},
        remove: () => {},
      },
      admin: {
        link: async () => {},
        unlink: async () => {},
      },
      userPath: {
        read: async () => options.cliPath?.location ?? '',
        write: async () => {},
      },
    },
  };

  const entry = path.join(resolveDir, 'src/main/main.ts');
  const realRequire = createRequire(entry);
  const customRequire = (id: string) => {
    if (id === 'electron') return electronStub;
    if (id === '__test_agent__') return agentStub;
    if (id === '__test_host__') return hostStub;
    if (id === '__test_cli_system__') return cliSystemStub;
    return realRequire(id);
  };

  const mainBundle = await mainBundlePromise;
  const prevHome = process.env.AUTHDECK_HOME;
  const prevError = console.error;
  process.env.AUTHDECK_HOME = home;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(' '));
  try {
    const mod: { exports: unknown } = { exports: {} };
    new Function('exports', 'require', 'module', '__filename', '__dirname', mainBundle)(
      mod.exports,
      customRequire,
      mod,
      entry,
      path.dirname(entry),
    );
    readyResolve();
    // Let app.whenReady(), startAgent(), and cliPath probe settle.
    for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
  } finally {
    if (prevHome === undefined) delete process.env.AUTHDECK_HOME;
    else process.env.AUTHDECK_HOME = prevHome;
  }

  const restoreConsole = () => {
    console.error = prevError;
  };

  const mainWindow = () => agentWindows[0]!;
  const fromMainFrame = () => ({ sender: mainWindow().webContents, senderFrame: mainWindow().webContents.mainFrame });
  const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
  };
  const waitFor = async (predicate: () => boolean, timeoutMs = 1000) => {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  return {
    home,
    receiveDir,
    appEvents,
    ipcListeners,
    ipcHandlers,
    windows: agentWindows,
    deckWindows,
    mainWindow,
    fromMainFrame,
    trayMenus,
    traySetContextMenuCalls: () => traySetContextMenuCalls,
    popupCalls,
    messageBoxCalls,
    openDialogCalls,
    clipboardWrites,
    openExternalCalls,
    showInFolderCalls,
    loginItemSettingsCalls,
    agentCalls,
    errors,
    emitAgentEvent: (event: AgentEvent) => emitAgentEvent(event),
    settle,
    waitFor,
    restoreConsole,
  };
}

describe('main.ts IPC sender, frame, and argument validation (Bug 1)', () => {
  it('gates all 24 non-transfer IPC channels by agent window webContents and mainFrame', async () => {
    const h = await bootMain();
    try {
      const win = h.mainWindow();
      win.emit('ready-to-show');
      const sentBefore = win.webContents.sent.length;
      const otherContents = new FakeWebContents();
      const badSenders = [
        { sender: otherContents, senderFrame: otherContents.mainFrame },
        { sender: win.webContents, senderFrame: { id: 'subframe' } },
        { sender: win.webContents, senderFrame: null },
      ];
      const nonTransferChannels = [
        [IPC.ready],
        [IPC.openPairing],
        [IPC.copyAddress],
        [IPC.unpair, 'pixel'],
        [IPC.setPairingRequested, true],
        [IPC.setStartAtSignIn, true],
        [IPC.chooseCommandRunner, { left: 10, bottom: 20 }],
        [IPC.openAccessibilitySettings],
        [IPC.retryStart],
        [IPC.openDeck],
        [IPC.resetDeck],
        [IPC.endGrant, 'g1'],
        [IPC.endAllGrants],
        [IPC.chooseCliPath, { left: 10, bottom: 20 }],
        [IPC.openSettings, { left: 10, bottom: 20 }],
        [IPC.setWebsitesRequested, true],
        [IPC.removeWebsite, 'https://groundwork.test'],
        [IPC.removeBrowser, 'web:1'],
        [IPC.showWebsitePin, 'https://groundwork.test'],
        [IPC.addProjectFolder],
        [IPC.removeProjectFolder, 1],
        [IPC.chooseEditor, 1, { left: 10, bottom: 20 }],
        [IPC.setAskFirst, 'k1', true],
      ] as const;

      for (const badEvent of badSenders) {
        for (const [channel, ...args] of nonTransferChannels) {
          h.ipcListeners.get(channel)!(badEvent, ...args);
        }
        assert.equal(await h.ipcHandlers.get(IPC.addWebsite)!(badEvent, 'https://evil.test'), null);
      }
      await h.settle();

      assert.equal(win.webContents.sent.length, sentBefore, 'ready/setPairingRequested must not fire from non-main-frame senders');
      assert.equal(h.agentCalls.openPairing, 0);
      assert.deepEqual(h.clipboardWrites, []);
      assert.deepEqual(h.messageBoxCalls, []);
      assert.deepEqual(h.loginItemSettingsCalls, []);
      assert.deepEqual(h.popupCalls, []);
      assert.deepEqual(h.openExternalCalls, []);
      assert.deepEqual(h.agentCalls.endGrant, []);
      assert.deepEqual(h.agentCalls.endAllGrants, []);
      assert.deepEqual(h.agentCalls.websites, []);
      assert.deepEqual(h.openDialogCalls, []);
    } finally {
      h.restoreConsole();
    }
  });

  it('rejects malformed IPC arguments without throwing TypeError and catches clipboard.writeText failures', async () => {
    const h = await bootMain({ clipboardWriteError: new Error('clipboard unavailable') });
    try {
      const win = h.mainWindow();
      win.emit('ready-to-show');
      const good = h.fromMainFrame();

      for (const badAnchor of [null, undefined, '10,20', {}, { left: NaN, bottom: 10 }, { left: 10, bottom: Infinity }, { left: '10', bottom: 20 }]) {
        h.ipcListeners.get(IPC.chooseCommandRunner)!(good, badAnchor);
        h.ipcListeners.get(IPC.chooseCliPath)!(good, badAnchor);
        h.ipcListeners.get(IPC.openSettings)!(good, badAnchor);
      }
      for (const badId of [null, undefined, 42, '', '   ', 'x'.repeat(300)]) {
        h.ipcListeners.get(IPC.unpair)!(good, badId);
        h.ipcListeners.get(IPC.endGrant)!(good, badId);
      }
      for (const badBool of [null, undefined, 'true', 1, {}]) {
        h.ipcListeners.get(IPC.setPairingRequested)!(good, badBool);
        h.ipcListeners.get(IPC.setStartAtSignIn)!(good, badBool);
        h.ipcListeners.get(IPC.setWebsitesRequested)!(good, badBool);
        h.ipcListeners.get(IPC.setAskFirst)!(good, 'k1', badBool);
      }
      for (const bad of [undefined, 42, {}, 'x'.repeat(3000)]) {
        h.ipcListeners.get(IPC.removeWebsite)!(good, bad);
        h.ipcListeners.get(IPC.removeBrowser)!(good, bad);
        h.ipcListeners.get(IPC.showWebsitePin)!(good, bad);
        h.ipcListeners.get(IPC.removeProjectFolder)!(good, String(bad));
        h.ipcListeners.get(IPC.chooseEditor)!(good, String(bad), { left: 1, bottom: 1 });
        assert.equal(await h.ipcHandlers.get(IPC.addWebsite)!(good, bad), null);
      }
      await h.settle();

      assert.deepEqual(h.popupCalls, [], 'malformed anchors must not pop up menus');
      assert.deepEqual(h.messageBoxCalls, [], 'malformed deviceId must not open unpair dialog');
      assert.deepEqual(h.agentCalls.endGrant, [], 'malformed grantId must not reach agent');
      assert.deepEqual(h.agentCalls.websites, [], 'malformed website requests must not reach agent');
      assert.deepEqual(h.loginItemSettingsCalls, [], 'non-boolean setStartAtSignIn must be ignored');

      // Valid anchor works.
      h.ipcListeners.get(IPC.openSettings)!(good, { left: 12, bottom: 34 });
      assert.equal(h.popupCalls.length, 1);

      // clipboard.writeText rejection is caught and logged instead of unhandled.
      let unhandled = false;
      const onUnhandled = () => {
        unhandled = true;
      };
      process.once('unhandledRejection', onUnhandled);
      try {
        h.ipcListeners.get(IPC.copyAddress)!(good);
        await h.settle();
      } finally {
        process.removeListener('unhandledRejection', onUnhandled);
      }
      assert.equal(unhandled, false, 'clipboard.writeText rejection must be caught');
      assert.ok(h.errors.some((line) => line.includes('clipboard unavailable')));
    } finally {
      h.restoreConsole();
    }
  });
});

describe('main.ts unhandled rejections on void sending.* (Bug 2)', () => {
  it('catches rejections from openSettings chooseReceiveDir and tray sendFiles', async () => {
    const h = await bootMain({ openDialogError: new Error('open dialog exploded') });
    try {
      const win = h.mainWindow();
      win.emit('ready-to-show');
      let unhandled = false;
      const onUnhandled = () => {
        unhandled = true;
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        // Trigger chooseReceiveDir from openSettings menu.
        h.ipcListeners.get(IPC.openSettings)!(h.fromMainFrame(), { left: 10, bottom: 20 });
        const chooseFolderItem = h.popupCalls.at(-1)!.template[2]!;
        (chooseFolderItem.click as () => void)();
        await h.settle();

        // Trigger pickAndSend from tray menu.
        const sendItem = h.trayMenus.at(-1)!.find((item) => String(item.label).startsWith('Send Files to'));
        assert.ok(sendItem?.click);
        (sendItem.click as () => void)();
        await h.settle();
      } finally {
        process.removeListener('unhandledRejection', onUnhandled);
      }
      assert.equal(unhandled, false);
      assert.ok(h.errors.some((line) => line.includes('chooseReceiveDir failed')));
      assert.ok(h.errors.some((line) => line.includes('pickAndSend failed')));
    } finally {
      h.restoreConsole();
    }
  });
});

describe('the right mouse button in the agent window', () => {
  it('sends picked files to the device whose row was pressed', async () => {
    const file = path.join(tempRoot, 'picked.txt');
    fs.writeFileSync(file, 'made up');
    const h = await bootMain({ platform: 'windows', openDialogPaths: [file], config: { devices: DEVICES_THAT_RECEIVE } });
    try {
      h.mainWindow().emit('ready-to-show');
      h.ipcListeners.get(IPC.openMenu)!(h.fromMainFrame(), { deviceId: 'pixel' }, { x: 40.4, y: 80.6 });
      const { template, opts } = h.popupCalls.at(-1)!;
      assert.deepEqual([(opts as { x: number }).x, (opts as { y: number }).y], [40, 81]);
      const send = template.find((item) => item.label === 'Send files to Pixel 8…')!;
      assert.equal(send.enabled, true);
      (send.click as () => void)();
      await h.waitFor(() => h.agentCalls.offerToDevice.length === 1);
      assert.equal(h.agentCalls.offerToDevice[0]!.deviceId, 'pixel');
    } finally {
      h.restoreConsole();
    }
  });

  it('asks before it unpairs', async () => {
    const h = await bootMain({ messageBoxResponse: 1 });
    try {
      h.ipcListeners.get(IPC.openMenu)!(h.fromMainFrame(), { deviceId: 'pixel' }, { x: 1, y: 1 });
      (h.popupCalls.at(-1)!.template.find((item) => item.label === 'Unpair Pixel 8…')!.click as () => void)();
      await h.settle();
      assert.equal(h.messageBoxCalls.length, 1);
      assert.deepEqual(h.agentCalls.revokeDevice, []);
    } finally {
      h.restoreConsole();
    }
  });

  it('opens for the agent window alone, and for nothing that is no place in it', async () => {
    const h = await bootMain();
    try {
      const listener = h.ipcListeners.get(IPC.openMenu)!;
      const other = new FakeWebContents();
      listener({ sender: other, senderFrame: other.mainFrame }, {}, { x: 1, y: 1 });
      for (const [target, at] of [[null, { x: 1, y: 1 }], [{ deviceId: 7 }, { x: 1, y: 1 }], [{ rowId: '' }, { x: 1, y: 1 }], [{}, { x: Number.NaN, y: 1 }], [{}, null], [{}, {}]]) listener(h.fromMainFrame(), target, at);
      assert.equal(h.popupCalls.length, 0);
      listener(h.fromMainFrame(), {}, { x: 1, y: 1 });
      assert.equal(h.popupCalls.length, 1);
    } finally {
      h.restoreConsole();
    }
  });
});

describe('websites in the agent window', () => {
  it('does what its view asks for, and asks before it adds or takes away', async () => {
    const h = await bootMain({ platform: 'windows', openDialogPaths: ['/code/lamp'] });
    try {
      const win = h.mainWindow();
      win.emit('ready-to-show');
      const from = h.fromMainFrame();
      const send = (channel: string, ...args: unknown[]) => h.ipcListeners.get(channel)!(from, ...args);
      send(IPC.setWebsitesRequested, true);
      const shown = () => win.webContents.sent.at(-1)!.args[0] as ViewState;
      assert.equal(shown().websitesRequested, true);
      assert.deepEqual(shown().websites!.websites.map((w) => w.origin), [SITE]);
      assert.equal(await h.ipcHandlers.get(IPC.addWebsite)!(from, 'https://work.example.com/x'), null);
      assert.match(await h.ipcHandlers.get(IPC.addWebsite)!(from, 'work.example.com') as string, /https:/);
      send(IPC.removeWebsite, SITE);
      send(IPC.removeBrowser, 'web:1');
      send(IPC.showWebsitePin, SITE);
      send(IPC.addProjectFolder);
      send(IPC.removeProjectFolder, 3);
      send(IPC.setAskFirst, 'k1', true);
      send(IPC.chooseEditor, 3, { left: 5, bottom: 6 });
      await h.settle();
      (h.popupCalls.at(-1)!.template.find((item) => item.label === 'Zed')!.click as () => void)();
      await h.settle();
      const wanted = [['add', 'https://work.example.com'], ['showPin', 'https://work.example.com'], ['remove', SITE], ['removeBrowser', 'web:1'], ['showPin', SITE], ['addFolder', '/code/lamp'], ['removeFolder', 3], ['setAskFirst', 'k1', true], ['setEditor', 3, 'zed']];
      const sorted = (calls: unknown[][]) => calls.map((call) => JSON.stringify(call)).sort();
      assert.deepEqual(sorted(h.agentCalls.websites), sorted(wanted));
      assert.equal(h.messageBoxCalls.length, 3, 'asked before adding a website and before taking one and a browser away');
      assert.ok(h.messageBoxCalls.every(({ parent }) => parent === win), 'the questions belong to the window');
    } finally {
      h.restoreConsole();
    }
  });

  it('leaves the websites when the tray opens the pairing of a phone', async () => {
    const h = await bootMain({ platform: 'windows' });
    try {
      const win = h.mainWindow();
      win.emit('ready-to-show');
      h.ipcListeners.get(IPC.setWebsitesRequested)!(h.fromMainFrame(), true);
      const pair = h.trayMenus.at(-1)!.find((item) => String(item.label).startsWith('Pair'))!;
      (pair.click as () => void)();
      const state = win.webContents.sent.at(-1)!.args[0] as ViewState;
      assert.deepEqual([state.websitesRequested, state.pairingRequested], [false, true]);
    } finally {
      h.restoreConsole();
    }
  });

  it('gives the field for an address the menu of a text field', async () => {
    const h = await bootMain({ platform: 'windows' });
    try {
      const flags = { canCut: false, canCopy: false, canPaste: true, canSelectAll: true };
      h.mainWindow().webContents.emit('context-menu', {}, { isEditable: false, editFlags: flags, x: 1, y: 1 });
      assert.equal(h.popupCalls.length, 0);
      h.mainWindow().webContents.emit('context-menu', {}, { isEditable: true, editFlags: flags, x: 1, y: 1 });
      assert.deepEqual(h.popupCalls.at(-1)!.template.map((item) => item.label), ['Cut', 'Copy', 'Paste', undefined, 'Select all']);
    } finally {
      h.restoreConsole();
    }
  });
});

describe("the deck's window", () => {
  it('opens without a frame of its own on Windows and follows the colours of the page', async () => {
    const h = await bootMain({ platform: 'windows' });
    try {
      await h.waitFor(() => h.deckWindows.length === 1);
      const { window, opts } = h.deckWindows[0]!;
      assert.equal(opts.titleBarStyle, 'hidden');
      assert.equal(opts.backgroundColor, '#F4F6F2');
      window.webContents.emit('did-change-theme-color', {}, '#deebf0');
      assert.deepEqual(window.backgroundColors, ['#DEEBF0']);
      assert.deepEqual(window.overlays, [{ color: '#DEEBF0', symbolColor: '#132227', height: 36 }]);
    } finally {
      h.restoreConsole();
    }
  });

  it('has a menu for text in its fields and nowhere else', async () => {
    const h = await bootMain();
    try {
      await h.waitFor(() => h.deckWindows.length === 1);
      const contents = h.deckWindows[0]!.window.webContents;
      const editFlags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
      contents.emit('context-menu', {}, { isEditable: false, editFlags });
      assert.equal(h.popupCalls.length, 0);
      contents.emit('context-menu', {}, { isEditable: true, editFlags });
      assert.deepEqual(h.popupCalls[0]!.template.map((item) => item.label ?? '-'), ['Cut', 'Copy', 'Paste', '-', 'Select All']);
    } finally {
      h.restoreConsole();
    }
  });
});

describe('main.ts showWindow() ready-to-show state machine (Bug 3)', () => {
  it('shows immediately after ready-to-show even when webContents.isLoading() is still true, without duplicate listeners', async () => {
    const h = await bootMain({ startedHidden: true });
    try {
      const win = h.mainWindow();
      assert.equal(win.showCalls, 0);
      assert.equal(win.listenerCount('ready-to-show'), 1);

      // ready-to-show fires while webContents.isLoading() is still true (the exact hang bug!).
      win.loading = true;
      win.emit('ready-to-show');
      assert.equal(win.showCalls, 0, 'started hidden: must stay hidden until requested');

      // Calling showWindow (via activate) must reveal immediately, not hang waiting for ready-to-show again.
      h.appEvents.emit('activate');
      assert.equal(win.showCalls, 1);
      assert.equal(win.focusCalls, 1);
      assert.equal(win.listenerCount('ready-to-show'), 0);
    } finally {
      h.restoreConsole();
    }
  });

  it('coalesces repeated showWindow() calls before ready-to-show into one reveal and resets after closed', async () => {
    const h = await bootMain({ startedHidden: false });
    try {
      const win = h.mainWindow();
      assert.equal(win.showCalls, 0, 'not shown before ready-to-show');
      assert.equal(win.listenerCount('ready-to-show'), 1);

      // Multiple showWindow() calls before ready-to-show must not attach duplicate listeners.
      h.appEvents.emit('activate');
      h.appEvents.emit('second-instance');
      assert.equal(win.listenerCount('ready-to-show'), 1);

      win.emit('ready-to-show');
      assert.equal(win.showCalls, 1);

      // Closing/destroying resets state so the next showWindow creates a new window waiting for its ready-to-show.
      win.destroy();
      h.appEvents.emit('activate');
      assert.equal(h.windows.length, 2);
      const next = h.windows[1]!;
      assert.equal(next.showCalls, 0);
      next.emit('ready-to-show');
      assert.equal(next.showCalls, 1);
    } finally {
      h.restoreConsole();
    }
  });
});

describe('main.ts dialogParent, destroyed guards, and deck unpaired mark (Bug 4)', () => {
  it('omits parent window on dialogs when window is hidden or minimized, and skips Menu.popup when destroyed', async () => {
    const h = await bootMain({ startedHidden: true });
    try {
      const win = h.mainWindow();
      win.emit('ready-to-show');
      assert.equal(win.isVisible(), false);

      // Window is hidden: confirmUnpair must not attach a modal sheet to it.
      h.ipcListeners.get(IPC.unpair)!(h.fromMainFrame(), 'pixel');
      await h.settle();
      assert.equal(h.messageBoxCalls.length, 1);
      assert.equal(h.messageBoxCalls[0]!.parent, undefined, 'hidden window must not be dialog parent');

      // Show window, then minimize: still must not be dialog parent.
      h.appEvents.emit('activate');
      win.minimized = true;
      h.ipcListeners.get(IPC.unpair)!(h.fromMainFrame(), 'pixel');
      await h.settle();
      assert.equal(h.messageBoxCalls[1]!.parent, undefined, 'minimized window must not be dialog parent');

      // Restore window (visible and not minimized): now IS dialog parent.
      win.restore();
      h.ipcListeners.get(IPC.unpair)!(h.fromMainFrame(), 'pixel');
      await h.settle();
      assert.equal(h.messageBoxCalls[2]!.parent, win, 'visible non-minimized window should be dialog parent');

      // Destroy window: Menu.popup channels do nothing.
      const good = h.fromMainFrame();
      win.destroy();
      h.ipcListeners.get(IPC.openSettings)!(good, { left: 10, bottom: 20 });
      h.ipcListeners.get(IPC.chooseCommandRunner)!(good, { left: 10, bottom: 20 });
      assert.equal(h.popupCalls.length, 0);
    } finally {
      h.restoreConsole();
    }
  });

  it('does not leave a stale deck/unpaired mark when agent.revokeDevice throws, and sets it when revoke succeeds', async () => {
    const failing = await bootMain({ revokeError: new Error('disk full'), messageBoxResponse: 0 });
    try {
      const win = failing.mainWindow();
      win.emit('ready-to-show');
      failing.ipcListeners.get(IPC.unpair)!(failing.fromMainFrame(), 'deck-1');
      await failing.settle();
      const markPath = path.join(failing.home, 'deck', 'unpaired');
      assert.equal(fs.existsSync(markPath), false, 'failed revokeDevice must not leave deck/unpaired mark');
      assert.equal(failing.messageBoxCalls.length, 2, 'confirmation + error dialog shown');
    } finally {
      failing.restoreConsole();
    }

    const ok = await bootMain({ messageBoxResponse: 0 });
    try {
      const win = ok.mainWindow();
      win.emit('ready-to-show');
      ok.ipcListeners.get(IPC.unpair)!(ok.fromMainFrame(), 'deck-1');
      await ok.settle();
      const markPath = path.join(ok.home, 'deck', 'unpaired');
      assert.equal(fs.existsSync(markPath), true, 'successful deck revoke must write deck/unpaired mark');
    } finally {
      ok.restoreConsole();
    }
  });
});

describe('main.ts Notification retention & progress tray skip (Bugs 6 & 7)', () => {
  it('wires click, close, and failed listeners on transfer notifications and reveals received files on click', async () => {
    const h = await bootMain();
    try {
      const win = h.mainWindow();
      win.emit('ready-to-show');
      const savedPath = path.join(h.receiveDir, 'photo.jpg');
      fs.writeFileSync(savedPath, 'img');

      h.emitAgentEvent({
        type: 'transfer.ended',
        transferId: 't-notif',
        deviceId: 'pixel',
        direction: 'upload',
        name: 'photo.jpg',
        outcome: 'done',
        savedPath,
        receiveDir: h.receiveDir,
      });
      await h.settle();

      assert.equal(FakeNotification.instances.length, 1);
      const notif = FakeNotification.instances[0]!;
      assert.equal(notif.shown, 1);
      assert.equal(notif.listenerCount('click'), 1);
      assert.equal(notif.listenerCount('close'), 1);
      assert.equal(notif.listenerCount('failed'), 1);

      notif.emit('click');
      await h.waitFor(() => h.showInFolderCalls.length === 1);
      assert.deepEqual(h.showInFolderCalls, [fs.realpathSync(savedPath)]);

      // Also verify close/failed handlers run cleanly.
      notif.emit('close');
      notif.emit('failed');
    } finally {
      h.restoreConsole();
    }
  });

  it('skips tray menu rebuilds on transfer.progress while still updating window webContents', async () => {
    const h = await bootMain();
    try {
      const win = h.mainWindow();
      win.emit('ready-to-show');
      const trayBefore = h.traySetContextMenuCalls();
      const sentBefore = win.webContents.sent.length;

      h.emitAgentEvent({
        type: 'transfer.progress',
        transferId: 't-prog',
        deviceId: 'pixel',
        direction: 'upload',
        name: 'archive.tar',
        bytesDone: 500,
        bytesTotal: 1000,
        bytesPerSecond: 100,
      });
      // Wait past TRANSFERS_PUBLISH_MS (250ms) so the throttled publish fires.
      await new Promise((resolve) => setTimeout(resolve, 280));

      assert.ok(win.webContents.sent.length > sentBefore, 'window receives transfer progress state');
      assert.equal(h.traySetContextMenuCalls(), trayBefore, 'transfer.progress must not rebuild tray menu');
    } finally {
      h.restoreConsole();
    }
  });

  it('three hundred files that arrive at once are neither three hundred notifications nor three hundred redraws', async () => {
    const h = await bootMain();
    try {
      const win = h.mainWindow();
      win.emit('ready-to-show');
      await h.settle();
      const states = () => win.webContents.sent.filter(({ channel }) => channel === IPC.state).map(({ args }) => args[0] as ViewState);
      const before = states().length;
      const told = FakeNotification.instances.length;
      const from = performance.now();
      for (let n = 1; n <= 300; n++) {
        const file = { transferId: `t${n}`, deviceId: 'pixel', direction: 'upload' as const, name: `${n}.jpg` };
        h.emitAgentEvent({ type: 'transfer.ended', ...file, outcome: 'done', savedPath: path.join(h.receiveDir, file.name), receiveDir: h.receiveDir });
      }
      const windows = Math.ceil((performance.now() - from) / 250);
      await new Promise((resolve) => setTimeout(resolve, 280));

      const redraws = states().slice(before);
      assert.ok(redraws.length <= windows + 1, `${redraws.length} redraws in ${windows} quarters of a second`);
      assert.equal(redraws.at(-1)!.transfers[0]!.name, '300.jpg', 'the window ends with what is true');
      assert.equal(FakeNotification.instances.length - told, 1);
    } finally {
      h.restoreConsole();
    }
  });
});

describe('main.ts non-macOS menu & escaping (Bug 10b)', () => {
  it('escapes & in chooseReceiverFromMenu and cliPathMenu on Windows', async () => {
    const h = await bootMain({
      platform: 'windows',
      cliPath: { state: 'installed', location: 'C:\\Users\\R&D\\bin', onPath: true },
      config: {
        devices: [
          { deviceId: 'd1', deviceName: 'Tom & Jerry', form: 'phone', linkKey: 'k1', pairedAt: '2026-01-01T00:00:00.000Z', lastSeenAt: new Date().toISOString() },
          { deviceId: 'd2', deviceName: 'A & B Tab', form: 'tablet', linkKey: 'k2', pairedAt: '2026-01-01T00:00:00.000Z', lastSeenAt: new Date().toISOString() },
        ],
      },
    });
    try {
      const win = h.mainWindow();
      win.emit('ready-to-show');
      // Must live outside agentHome so FileSending allows sending it.
      const file = path.join(tempRoot, 'hello.txt');
      fs.writeFileSync(file, 'hi');

      // chooseCliPath menu escapes path containing &.
      h.ipcListeners.get(IPC.chooseCliPath)!(h.fromMainFrame(), { left: 10, bottom: 20 });
      const cliLabels = h.popupCalls.at(-1)!.template.map((item) => item.label);
      assert.ok(
        cliLabels.some((label) => String(label).includes('C:\\Users\\R&&D\\bin')),
        `expected escaped path in cliPathMenu, got: ${cliLabels.join(' | ')}`,
      );

      // sendFiles with 2 receivers opens chooseReceiverFromMenu with escaped device names.
      const popupsBeforeSend = h.popupCalls.length;
      h.ipcListeners.get(IPC.sendFiles)!(h.fromMainFrame(), [file]);
      await h.waitFor(() => h.popupCalls.length > popupsBeforeSend);
      const receiverMenu = h.popupCalls.at(-1)!.template;
      const receiverLabels = receiverMenu.map((item) => item.label).filter(Boolean);
      assert.ok(receiverLabels.some((label) => String(label).includes('Tom && Jerry')), `got: ${receiverLabels.join(' | ')}`);
      assert.ok(receiverLabels.some((label) => String(label).includes('A && B Tab')), `got: ${receiverLabels.join(' | ')}`);
      // Resolve the menu click so the pending promise settles immediately.
      const firstReceiver = receiverMenu.find((item) => item.click);
      (firstReceiver!.click as () => void)();
      await h.settle();
    } finally {
      h.restoreConsole();
    }
  });
});

describe('renderer.ts dragover dropEffect when file transfer is off (Bug 9)', () => {
  it('sets dropEffect to none when state.receiveDir is null even if receivers is non-empty', () => {
    const bundled = buildSync({
      entryPoints: ['src/renderer/renderer.ts'],
      absWorkingDir: resolveDir,
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'iife',
      target: 'chrome140',
    });
    const code = bundled.outputFiles[0]!.text;

    const docListeners = new Map<string, ((event: unknown) => void)[]>();
    const makeElement = () => ({
      className: '',
      textContent: '',
      title: '',
      hidden: true,
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      disabled: false,
      setAttribute: () => {},
      append: () => {},
      replaceChildren: () => {},
      addEventListener: () => {},
      getBoundingClientRect: () => ({ left: 0, bottom: 0 }),
    });
    const elements = new Map<string, ReturnType<typeof makeElement>>();
    const getEl = (id: string) => {
      let el = elements.get(id);
      if (!el) {
        el = makeElement();
        elements.set(id, el);
      }
      return el;
    };

    let pushState!: (state: ViewState) => void;
    const fakeWindow = {
      addEventListener: () => {},
      authdeck: {
        onState: (listener: (state: ViewState) => void) => {
          pushState = listener;
        },
        openPairing: () => {},
        copyAddress: () => {},
        unpair: () => {},
        setPairingRequested: () => {},
        setStartAtSignIn: () => {},
        chooseCommandRunner: () => {},
        openAccessibilitySettings: () => {},
        retryStart: () => {},
        endGrant: () => {},
        endAllGrants: () => {},
        chooseCliPath: () => {},
        openDeck: () => {},
        resetDeck: () => {},
        sendDroppedFiles: () => {},
        pickFilesToSend: () => {},
        cancelTransfer: () => {},
        showReceivedFile: () => {},
        openSettings: () => {},
        openMenu: () => {},
      },
    };
    const fakeDocument = {
      activeElement: null,
      getElementById: getEl,
      createElement: () => makeElement(),
      createElementNS: () => makeElement(),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        const list = docListeners.get(type) ?? [];
        list.push(listener);
        docListeners.set(type, list);
      },
    };

    let intervalHandle: ReturnType<typeof setInterval> | null = null;
    const trackedSetInterval = (fn: () => void, ms: number) => {
      intervalHandle = setInterval(fn, ms);
      intervalHandle.unref();
      return intervalHandle;
    };

    try {
      new Function('window', 'document', 'setInterval', code)(fakeWindow, fakeDocument, trackedSetInterval);

      const fireDragover = () => {
        const dataTransfer = { types: ['Files'], dropEffect: 'uninitialized' };
        const event = { dataTransfer, preventDefault: () => {} };
        for (const listener of docListeners.get('dragover') ?? []) listener(event);
        return dataTransfer.dropEffect;
      };

      const base: ViewState = {
        platform: 'macos',
        version: '0.5.0',
        computerName: 'Mac',
        agent: { state: 'running', port: 7142, hosts: ['192.168.1.5'], keyWords: ['a', 'b', 'c', 'd', 'e', 'f'], pairing: null },
        devices: [{ deviceId: 'pixel', deviceName: 'Pixel 8', form: 'phone', connected: true, lastSeenAt: '2026-01-01T00:00:00.000Z', needsRepair: false }],
        activity: [],
        grants: [],
        cliPath: null,
        startAtSignIn: false,
        commandRunner: null,
        needsAccessibility: false,
        pairingRequested: false,
        transfers: [],
        receivers: [{ deviceId: 'pixel', deviceName: 'Pixel 8', connected: true }],
        receiveDir: null,
      };

      pushState(base);
      assert.equal(fireDragover(), 'none', 'dropEffect must be none when receiveDir is null');

      pushState({ ...base, receiveDir: { short: '~/Downloads/AuthDeck', full: '/Users/ada/Downloads/AuthDeck' }, receivers: [] });
      assert.equal(fireDragover(), 'none', 'dropEffect must be none when receivers is empty');

      pushState({ ...base, receiveDir: { short: '~/Downloads/AuthDeck', full: '/Users/ada/Downloads/AuthDeck' } });
      assert.equal(fireDragover(), 'copy', 'dropEffect is copy when receiveDir is set and receivers exist');
    } finally {
      if (intervalHandle) clearInterval(intervalHandle);
    }
  });
});

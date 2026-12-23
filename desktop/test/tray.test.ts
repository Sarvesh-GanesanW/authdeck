/** AgentTray: memoization of native menu/tooltip updates, transfer-off hiding, and non-macOS & escaping. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildSync } from 'esbuild';
import type { MenuItemConstructorOptions } from 'electron';
import type { ViewState } from '../src/shared/state.ts';
import type { TrayActions } from '../src/main/tray.ts';

interface FakeTrayHarness {
  AgentTray: new (resources: string, platform: ViewState['platform'], actions: TrayActions, barIsDark?: boolean) => {
    update(state: ViewState): void;
    lieOn(barIsDark: boolean): void;
  };
  tooltips: string[];
  menus: MenuItemConstructorOptions[][];
  images: string[];
  setContextMenuCalls: () => number;
}

function loadAgentTray(): FakeTrayHarness {
  const resolveDir = path.resolve(import.meta.dirname, '..');
  const bundled = buildSync({
    stdin: {
      contents: `export { AgentTray } from './src/main/tray';`,
      resolveDir,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
  });
  const code = bundled.outputFiles[0]!.text;
  const entry = path.join(resolveDir, 'src/main/tray.ts');
  const realRequire = createRequire(entry);

  const tooltips: string[] = [];
  const menus: MenuItemConstructorOptions[][] = [];
  const images: string[] = [];
  let contextMenuCalls = 0;

  class FakeTray {
    constructor(image: { file: string }) {
      images.push(path.basename(image.file));
    }
    setImage(image: { file: string }): void {
      images.push(path.basename(image.file));
    }
    setToolTip(text: string): void {
      tooltips.push(text);
    }
    setContextMenu(menu: { template: MenuItemConstructorOptions[] }): void {
      contextMenuCalls++;
      menus.push(menu.template);
    }
    on(): void {}
  }

  const electronStub = {
    Tray: FakeTray,
    Menu: {
      buildFromTemplate: (template: MenuItemConstructorOptions[]) => ({ template }),
    },
    nativeImage: {
      createFromPath: (file: string) => ({ file, setTemplateImage: () => {} }),
    },
  };

  const customRequire = (id: string) => (id === 'electron' ? electronStub : realRequire(id));
  const mod: { exports: unknown } = { exports: {} };
  new Function('exports', 'require', 'module', '__filename', '__dirname', code)(
    mod.exports,
    customRequire,
    mod,
    entry,
    path.dirname(entry),
  );
  return {
    AgentTray: (mod.exports as { AgentTray: FakeTrayHarness['AgentTray'] }).AgentTray,
    tooltips,
    menus,
    images,
    setContextMenuCalls: () => contextMenuCalls,
  };
}

function baseState(overrides: Partial<ViewState> = {}): ViewState {
  return {
    platform: 'windows',
    version: '0.5.0',
    computerName: 'Work PC',
    agent: { state: 'running', port: 7142, hosts: ['192.168.1.5'], keyWords: ['a', 'b', 'c', 'd', 'e', 'f'], pairing: null },
    devices: [
      { deviceId: 'pixel', deviceName: 'Pixel 8', form: 'phone', connected: true, lastSeenAt: '2026-01-01T00:00:00.000Z', needsRepair: false },
    ],
    activity: [],
    grants: [],
    cliPath: null,
    startAtSignIn: false,
    commandRunner: null,
    needsAccessibility: false,
    pairingRequested: false,
    transfers: [],
    receivers: [{ deviceId: 'pixel', deviceName: 'Pixel 8', connected: true }],
    receiveDir: { short: '~\\Downloads\\AuthDeck', full: 'C:\\Users\\Ada\\Downloads\\AuthDeck' },
    ...overrides,
  };
}

const noopActions: TrayActions = {
  open: () => {},
  openDeck: () => {},
  pair: () => {},
  setStartAtSignIn: () => {},
  endGrants: () => {},
  sendFiles: () => {},
  quit: () => {},
};

describe('AgentTray', () => {
  it('lies on the taskbar of Windows in one colour, dark on a light bar and light on a dark one', () => {
    const { AgentTray, images } = loadAgentTray();
    const tray = new AgentTray('/resources', 'windows', noopActions, false);
    for (const dark of [false, true, true, false]) tray.lieOn(dark);
    assert.deepEqual(images, ['trayOnLight.png', 'trayOnDark.png', 'trayOnLight.png']);
  });

  it('leaves the colour to a Mac, and brings its own ground on Linux', () => {
    for (const [platform, file] of [['macos', 'trayTemplate.png'], ['linux', 'tray.png']] as const) {
      const { AgentTray, images } = loadAgentTray();
      new AgentTray('/resources', platform, noopActions, false).lieOn(true);
      assert.deepEqual(images, [file]);
    }
  });

  it('has a drawing of its own for every size of the taskbar', () => {
    const files = readdirSync(new URL('../resources/tray', import.meta.url));
    for (const name of ['trayOnLight', 'trayOnDark']) for (const size of ['', '@1.25x', '@1.5x', '@2x']) assert.ok(files.includes(`${name}${size}.png`), name + size);
  });

  it('memoizes menu and tooltip so transfer progress / activity churn does not rebuild the native menu', () => {
    const harness = loadAgentTray();
    const tray = new harness.AgentTray('/resources', 'windows', noopActions);
    const first = baseState();
    tray.update(first);
    assert.equal(harness.setContextMenuCalls(), 1);
    assert.deepEqual(harness.tooltips, ['AuthDeck Agent']);

    // Progress updates change transfers and activity, but nothing tray-visible.
    for (let done = 100; done <= 500; done += 100) {
      tray.update(
        baseState({
          transfers: [
            {
              rowId: 't1',
              at: 1000,
              direction: 'send',
              deviceName: 'Pixel 8',
              name: 'big.zip',
              size: 1000,
              bytesDone: done,
              bytesPerSecond: 100,
              state: 'moving',
              deviceConnected: true,
              reason: null,
              canShow: false,
            },
          ],
        }),
      );
    }
    assert.equal(harness.setContextMenuCalls(), 1, 'identical tray state must not call setContextMenu again');
    assert.equal(harness.tooltips.length, 1, 'identical tooltip must not call setToolTip again');

    // Changing a tray-visible field (startAtSignIn) rebuilds the menu once.
    tray.update(baseState({ startAtSignIn: true }));
    assert.equal(harness.setContextMenuCalls(), 2);
  });

  it('hides "Send files to …" items when receiveDir is null even if receivers is non-empty', () => {
    const harness = loadAgentTray();
    const tray = new harness.AgentTray('/resources', 'windows', noopActions);
    tray.update(baseState({ receiveDir: null }));
    const labels = harness.menus.at(-1)!.map((item) => item.label).filter(Boolean);
    assert.ok(!labels.some((label) => String(label).startsWith('Send ')), `expected no Send item, got: ${labels.join(', ')}`);
  });

  it('escapes & as && in dynamic menu labels on Windows/Linux (not macOS), keeping tooltip unescaped', () => {
    const future = Date.now() + 60_000;
    const state = baseState({
      devices: [
        { deviceId: 'd1', deviceName: 'Tom & Jerry', form: 'phone', connected: true, lastSeenAt: '2026-01-01T00:00:00.000Z', needsRepair: false },
      ],
      receivers: [{ deviceId: 'd1', deviceName: 'Tom & Jerry', connected: true }],
      grants: [{ grantId: 'g1', setId: 's1', setName: 'R&D Prod', by: 'Tom & Jerry', startedAt: Date.now(), endsAt: future, uses: [] }],
    });

    const win = loadAgentTray();
    new win.AgentTray('/resources', 'windows', noopActions).update(state);
    const winLabels = win.menus.at(-1)!.map((item) => item.label).filter(Boolean) as string[];
    assert.ok(winLabels.includes('Tom && Jerry connected'), `device line must escape &: ${winLabels.join(' | ')}`);
    assert.ok(winLabels.some((label) => label.startsWith('R&&D Prod allowed until ')), `grant line must escape &: ${winLabels.join(' | ')}`);
    assert.ok(winLabels.includes('Send files to Tom && Jerry…'), `send item must escape &: ${winLabels.join(' | ')}`);
    assert.match(win.tooltips.at(-1)!, /R&D Prod allowed until /, 'tooltip must stay unescaped');
    assert.ok(!win.tooltips.at(-1)!.includes('R&&D'), 'tooltip must not double &');

    const mac = loadAgentTray();
    new mac.AgentTray('/resources', 'macos', noopActions).update({ ...state, platform: 'macos' });
    const macLabels = mac.menus.at(-1)!.map((item) => item.label).filter(Boolean) as string[];
    assert.ok(macLabels.includes('Tom & Jerry connected'));
    assert.ok(macLabels.some((label) => label.startsWith('R&D Prod allowed until ')));
    assert.ok(macLabels.includes('Send Files to Tom & Jerry…'));
  });
});

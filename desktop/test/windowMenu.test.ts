/** The menu of the right mouse button in the agent window: what it offers for each row, and what it asks for. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MenuItemConstructorOptions } from 'electron';
import { windowMenuItems, type WindowMenuActions } from '../src/main/windowMenu.ts';
import type { DeviceView, MenuTarget, ViewState } from '../src/shared/state.ts';
import type { TransferRowView } from '../src/shared/transfers.ts';

const device = (deviceId: string, deviceName: string, form: DeviceView['form']): DeviceView => ({ deviceId, deviceName, form, connected: true, lastSeenAt: '2026-01-01T00:00:00.000Z', needsRepair: false });
const file = (rowId: string, over: Partial<TransferRowView>): TransferRowView => ({ rowId, at: 1, direction: 'send', deviceName: 'Pixel 8', name: 'notes.md', size: 10, bytesDone: 0, bytesPerSecond: 0, state: 'waiting', deviceConnected: true, reason: null, canShow: false, ...over });

function state(over: Partial<ViewState> = {}): ViewState {
  return {
    platform: 'windows',
    version: '0.6.0',
    computerName: 'Workbench',
    agent: { state: 'running', port: 1, hosts: ['192.0.2.1'], keyWords: [], pairing: null },
    devices: [device('p', 'Tom & Jo', 'phone'), device('t', 'Kitchen tablet', 'tablet'), device('d', 'Workbench', 'computer')],
    activity: [],
    grants: [],
    cliPath: null,
    startAtSignIn: false,
    commandRunner: null,
    needsAccessibility: false,
    pairingRequested: false,
    transfers: [file('waits', {}), file('moves', { state: 'moving' }), file('here', { direction: 'receive', state: 'done', canShow: true }), file('gone', { state: 'failed' })],
    receivers: [{ deviceId: 'p', deviceName: 'Tom & Jo', connected: true }],
    receiveDir: { short: '~/Downloads', full: '/home/sam/Downloads' },
    websites: { websites: [], asked: [], folders: [], editors: [], commandKeys: [] },
    websitePin: null,
    connectedBrowsers: [],
    websitesRequested: false,
    ...over,
  };
}

function open(target: MenuTarget, over: Partial<ViewState> = {}) {
  const asked: string[] = [];
  const note = (name: string) => (id?: string | null) => void asked.push(id === undefined ? name : `${name} ${id}`);
  const actions: WindowMenuActions = { sendFiles: note('send'), unpair: note('unpair'), pairAnother: note('pair'), openDeck: note('deck'), resetDeck: note('reset'), cancelTransfer: note('cancel'), showReceived: note('show'), showWebsitePin: note('pin'), removeWebsite: note('away'), addFolder: note('folder') };
  const items = windowMenuItems(target, state(over), actions);
  const press = (label: string) => (items.find((i) => i.label === label)!.click as () => void)();
  return { items, asked, press, labels: items.map((i: MenuItemConstructorOptions) => i.label ?? '-') };
}

describe('the menu of the right mouse button in the agent window', () => {
  it('sends files to the phone it was opened on, and unpairs it', () => {
    const { labels, press, asked } = open({ deviceId: 'p' });
    assert.deepEqual(labels, ['Send files to Tom && Jo…', '-', 'Unpair Tom && Jo…']);
    press('Send files to Tom && Jo…');
    press('Unpair Tom && Jo…');
    assert.deepEqual(asked, ['send p', 'unpair p']);
  });

  it('greys out sending to a device that takes no files, and while file transfer is off', () => {
    assert.equal(open({ deviceId: 't' }).items[0]!.enabled, false);
    assert.equal(open({ deviceId: 'p' }, { receiveDir: null }).items[0]!.enabled, false);
    assert.equal(open({ deviceId: 'p' }).items[0]!.enabled, true);
  });

  it('opens, resets and unpairs the deck on its row', () => {
    const { labels, press, asked } = open({ deviceId: 'd' });
    assert.deepEqual(labels, ['Open deck', '-', 'Reset deck…', 'Unpair deck…']);
    for (const label of ['Open deck', 'Reset deck…', 'Unpair deck…']) press(label);
    assert.deepEqual(asked, ['deck', 'reset', 'unpair d']);
  });

  it('offers for a file what its button does', () => {
    for (const rowId of ['waits', 'moves']) {
      const { labels, press, asked } = open({ rowId });
      assert.deepEqual(labels, ['Cancel transfer']);
      press('Cancel transfer');
      assert.deepEqual(asked, [`cancel ${rowId}`]);
    }
    const { labels, press, asked } = open({ rowId: 'here' });
    assert.deepEqual(labels, ['Show in Explorer']);
    press('Show in Explorer');
    assert.deepEqual(asked, ['show here']);
  });

  it('offers the rest of the window everywhere else, also on a row that is gone', () => {
    for (const target of [{}, { rowId: 'gone' }, { deviceId: 'nobody' }]) {
      assert.deepEqual(open(target).labels, ['Send files to Tom && Jo…', '-', 'Pair another device', 'Open deck']);
    }
    assert.deepEqual(open({}, { receivers: [], devices: [device('p', 'Pixel 8', 'phone')] }).labels, ['Pair another device', 'Open a deck here']);
  });

  it('shows and hides the PIN of a website, and takes it away', () => {
    const site = (origin: string) => ({ origin, browsers: [], phoneKeys: 0 });
    const over: Partial<ViewState> = { websitesRequested: true, websites: { websites: [site('https://groundwork.test'), site('http://localhost:3000')], asked: ['https://other.test'], folders: [], editors: [], commandKeys: [] } };
    const closed = open({ site: 'https://groundwork.test' }, over);
    assert.deepEqual(closed.labels, ['Show PIN', '-', 'Take away…']);
    closed.press('Show PIN');
    closed.press('Take away…');
    assert.deepEqual(closed.asked, ['pin https://groundwork.test', 'away https://groundwork.test']);
    const shown = open({ site: 'https://groundwork.test' }, { ...over, websitePin: { site: 'https://groundwork.test', pin: '482913', closesAt: 1 } });
    shown.press('Hide PIN');
    assert.deepEqual(shown.asked, ['pin null']);
    assert.deepEqual(open({ site: 'http://localhost:3000' }, over).labels, ['Take away…'], 'a page on this computer has no PIN');
    for (const target of [{}, { site: 'https://other.test' }, { deviceId: 'p' }]) assert.deepEqual(open(target, over).labels, ['Add a project folder…']);
    assert.deepEqual(open({ site: 'https://groundwork.test' }, { ...over, websitesRequested: false }).labels[0], 'Send files to Tom && Jo…', 'only in the view that shows websites');
  });

  it('speaks as a Mac does on a Mac', () => {
    assert.deepEqual(open({ deviceId: 'd' }, { platform: 'macos' }).labels, ['Open Deck', '-', 'Reset Deck…', 'Unpair Deck…']);
    assert.deepEqual(open({ deviceId: 'p' }, { platform: 'macos' }).labels[0], 'Send Files to Tom & Jo…');
  });

  it('has nothing to offer while pairing, starting or stopped', () => {
    assert.deepEqual(open({ deviceId: 'p' }, { pairingRequested: true }).items, []);
    assert.deepEqual(open({}, { agent: { state: 'starting' } }).items, []);
    assert.deepEqual(open({}, { agent: { state: 'failed', message: 'no' } }).items, []);
  });
});

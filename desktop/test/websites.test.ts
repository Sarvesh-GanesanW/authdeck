import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';
import type { AgentConfig } from '../../agent/src/config.ts';
import type { WebsiteControl, WebsiteControlDeps } from '../../agent/src/deck/control.ts';
import type { AgentEvent } from '../../agent/src/events.ts';
import type { AgentHost, AgentHostDeps } from '../src/main/agentHost.ts';
import type { WebsiteWindow, WebsiteWindowDeps, questionText } from '../src/main/websites.ts';

const SITE = 'https://groundwork.test';

interface Loaded {
  WebsiteWindow: new (deps: WebsiteWindowDeps) => WebsiteWindow;
  WebsiteControl: new (deps: WebsiteControlDeps) => WebsiteControl;
  AgentHost: new (home: string, name: string, onChange: (event?: AgentEvent) => void, onNotice?: () => void, deps?: Partial<AgentHostDeps>) => AgentHost;
  questionText: typeof questionText;
}

function load(): Loaded {
  const resolveDir = path.resolve(import.meta.dirname, '..');
  const contents = `
    export { WebsiteWindow, questionText } from './src/main/websites';
    export { WebsiteControl } from '../agent/src/deck/control';
    export { AgentHost } from './src/main/agentHost';`;
  const bundled = buildSync({ stdin: { contents, resolveDir, loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] });
  const realRequire = createRequire(path.join(resolveDir, 'src/main/main.ts'));
  const mod: { exports: unknown } = { exports: {} };
  new Function('exports', 'require', 'module', bundled.outputFiles[0]!.text)(mod.exports, (id: string) => (id === 'electron' ? { Notification: { isSupported: () => false } } : realRequire(id)), mod);
  return mod.exports as Loaded;
}

const loaded = load();

/** `takes`: how long the person looks at each question, in ms; long enough unless a test says so. */
function world(answers: number[], takes: number[] = []) {
  let clock = 0;
  const config = { devices: [], pin: '1', pairSecret: 's' } as unknown as AgentConfig;
  const asked: { message: string; detail?: string; buttons?: string[]; defaultId?: number; cancelId?: number }[] = [];
  const pins: string[] = [];
  let forward = 0;
  let dropped = 0;
  const control = new loaded.WebsiteControl({
    config: () => config,
    update: (change) => (change(config), config),
    catalog: { snapshot: () => [] } as never,
    commandKeys: () => [],
    phoneKeys: () => 0,
    openPairing: (site) => (pins.push(site), { pin: '123456', pairSecret: 's', closesAt: 1, site }),
    closePairing: () => {},
    dropUnpaired: () => dropped++,
    changed: () => {},
  });
  const window = new loaded.WebsiteWindow({
    control: () => control,
    closePin: () => {},
    bringForward: () => forward++,
    message: async (options) => {
      asked.push(options);
      clock += takes.shift() ?? 5000;
      return { response: answers.shift() ?? 1 };
    },
    now: () => clock,
    chooseFolder: async () => null,
    changed: () => {},
  });
  return { window, control, config, asked, pins, dropped: () => dropped, forward: () => forward, listed: () => control.view().websites.map((w) => w.origin) };
}

describe('websites in the window', () => {
  it('puts a website on the list only after the exact address was confirmed, and shows its PIN', async () => {
    const w = world([1, 0]);
    assert.deepEqual(w.listed(), []);
    assert.equal(await w.window.add('https://Groundwork.test/deck?x'), null);
    assert.deepEqual(w.listed(), [], 'cancelled');
    assert.equal(await w.window.add('https://Groundwork.test/deck?x'), null);
    assert.deepEqual(w.listed(), [SITE]);
    assert.deepEqual(w.pins, [SITE]);
    assert.ok(w.asked.every((q) => q.message.includes(SITE) && q.defaultId === 1 && q.cancelId === 1), 'Enter and Escape change nothing');
    assert.match((await w.window.add(SITE))!, /already/);
  });

  it('says what is wrong with an address, asks nothing for it, and warns about look-alikes', async () => {
    const w = world([1]);
    for (const wrong of ['groundwork.test', 'http://groundwork.test', '', 'null']) assert.ok(await w.window.add(wrong));
    assert.equal(w.asked.length, 0);
    await w.window.add('https://gr\u043eundwork.test');
    assert.match(w.asked[0]!.message, /xn--/);
    assert.match(w.asked[0]!.detail!, /look like other letters/);
  });

  it('takes one browser away after a question, and leaves the website and its other browsers', async () => {
    const w = world([0, 1, 0]);
    await w.window.add(SITE);
    const browser = (deviceId: string, deviceName: string) => ({ deviceId, deviceName, linkKey: deviceId, pairedAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z', site: SITE });
    w.config.websiteDevices = [browser('web:1', 'Chrome'), browser('web:2', 'Edge')];
    const left = () => w.control.view().websites[0]!.browsers.map((b) => b.name);
    await w.window.removeBrowser('web:1');
    assert.deepEqual(left(), ['Chrome', 'Edge'], 'cancelled');
    await w.window.removeBrowser('web:1');
    assert.deepEqual(left(), ['Edge']);
    assert.deepEqual(w.listed(), [SITE]);
    assert.equal(w.dropped(), 1, 'cut off at once');
    assert.match(w.asked.at(-1)!.message, /^Take Chrome away from https:\/\/groundwork\.test\?$/);
    const questions = w.asked.length;
    await w.window.removeBrowser('web:9');
    assert.equal(w.asked.length, questions, 'nothing to ask for a browser that is gone');
  });

  it('asks before a marked key runs: only the button is a yes', async () => {
    const question = { site: SITE, key: 'Tests\u202e', title: 'Command', detail: `npm test\u0007 ${'x'.repeat(2000)}` };
    const signal = new AbortController().signal;
    const w = world([0, 1, 5]);
    assert.equal(await w.window.ask({ ...question, signal }), true);
    assert.equal(await w.window.ask({ ...question, signal }), false);
    assert.equal(await w.window.ask({ ...question, signal }), false);
    assert.equal(w.forward(), 3);
    assert.equal(await world([0]).window.ask({ ...question, signal: AbortSignal.abort() }), false, 'too late');
    const text = loaded.questionText(question);
    assert.equal(text.message, `Run "Tests" for ${SITE}?`);
    assert.doesNotMatch(text.detail, /[\u0007\u202e]/);
    assert.match(text.detail, /It goes on\. \d+ characters/);
  });
});

describe('a click that was meant for the page', () => {
  // The website chooses the moment the question appears, so it can put it under a click that is on its way.
  const question = { site: SITE, key: 'Tests', title: 'Command', detail: 'npm test' };

  it('is no yes: one that comes faster than anybody reads is asked again', async () => {
    const signal = new AbortController().signal;
    const quick = world([0, 0, 0], [40, 600, 3000]);
    assert.equal(await quick.window.ask({ ...question, signal }), true);
    assert.equal(quick.asked.length, 3);
    assert.match(quick.asked[1]!.detail!, /too fast/);
    assert.doesNotMatch(quick.asked[0]!.detail!, /too fast/);
    const thenNo = world([0, 1], [40, 3000]);
    assert.equal(await thenNo.window.ask({ ...question, signal }), false);
    const no = world([1, 0], [40]);
    assert.equal(await no.window.ask({ ...question, signal }), false, 'a no counts at once');
    assert.equal(no.asked.length, 1);
  });

  it('asks nothing again once the time is over', async () => {
    const over = new AbortController();
    const w = world([0, 0], [40]);
    const asking = w.window.ask({ ...question, signal: over.signal });
    over.abort();
    assert.equal(await asking, false);
    assert.equal(w.asked.length, 1);
  });
});

describe('the list of what ran in the window', () => {
  it('keeps the website, and asks through the window', async () => {
    let options: { onEvent?: (event: AgentEvent) => void; onAsk?: unknown } = {};
    const onAsk = async () => false;
    const host = new loaded.AgentHost('unused', 'AuthDeck', () => {}, () => {}, {
      startAgent: (async (given: typeof options) => ((options = given), { stop: async () => {}, connectedDeviceIds: () => new Set(), env: undefined })) as never,
      carryOverLegacyHome: () => null,
      onVaultRetired: () => {},
      onAsk,
      log: () => {},
    });
    await host.start();
    assert.equal(options.onAsk, onAsk);
    options.onEvent!({ type: 'action.started', actionId: 1, deviceName: 'Chrome', at: 1, title: 'Tests', detail: 'npm test', site: SITE });
    options.onEvent!({ type: 'action.started', actionId: 2, deviceName: 'Phone', at: 2, title: 'Docs', detail: 'x' });
    assert.deepEqual(host.recentActivity().map((item) => (item.kind === 'action' ? item.site : 'env')), [undefined, SITE]);
  });
});

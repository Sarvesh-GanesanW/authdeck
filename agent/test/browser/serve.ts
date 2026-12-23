/**
 * The website side of the agent for a test in a real browser: a real server over real files in a
 * temp folder, without the desktop window, with a few harmless keys. It knows no installed program,
 * so nothing it does can open one.
 *
 *   AUTHDECK_HOME=<temp folder> node --import tsx test/browser/serve.ts <port>
 *
 * SITE=https://groundwork.test and SITE_AT=http://127.0.0.1:8851 lead calls to that website to a server
 * of the test. A page the agent would open there is written down, never opened.
 *
 * It answers one JSON line per JSON line on stdin: { do: "add" | "remove" | "pin" | "folder" | "mark" | "answer" | "view" | "log" | "apps" | "phone" | "opened", … }.
 */
import '../setup/ownPipe';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { runBackgroundCommand } from '../../src/actions/background';
import type { BuildContext } from '../../src/actions/context';
import { linuxActions } from '../../src/actions/linux';
import { macActions } from '../../src/actions/mac';
import { ActionRunner } from '../../src/actions/runner';
import { windowsActions } from '../../src/actions/windows';
import { AppCatalog } from '../../src/apps/catalog';
import { generatePairSecret, generatePin, loadConfig, loadLinkKey, updateConfig, type AgentConfig } from '../../src/config';
import { WebsiteControl } from '../../src/deck/control';
import { DeckAgent } from '../../src/deck/deckAgent';
import type { AgentEvent } from '../../src/events';
import type { FocusTracker } from '../../src/focus';
import { currentPlatform } from '../../src/host';
import type { IconService } from '../../src/icons/service';
import { writeOwnFile } from '../../src/ownFile';
import { Pairing, allowedWebsites } from '../../src/pairing';
import { DECK_FEATURE, DEFAULT_PORT, PROTOCOL_VERSION, SITE_KEYS_FEATURE, WORK_FEATURE, type SharedPage } from '../../src/protocol';
import { SiteKeys } from '../../src/deck/siteKeys';
import { AgentServer } from '../../src/server';
import type { VaultStore } from '../../src/vaultStore';
import { createToolLookup } from '../../src/which';
import { WorkRecipes } from '../../src/work/recipes';

const port = Number(process.argv[2]);
const home = path.resolve(process.env.AUTHDECK_HOME ?? '');
if (!process.env.AUTHDECK_HOME || !home.startsWith(fs.realpathSync(os.tmpdir())) && !home.startsWith(path.resolve(os.tmpdir()))) throw new Error('AUTHDECK_HOME must be a folder in the temp folder: this never touches a real AuthDeck.');
if (!Number.isInteger(port) || port < 1024 || port === DEFAULT_PORT) throw new Error('Give a port that is not the one of the real agent.');

const events: AgentEvent[] = [];
const log = () => {};
const emit = (event: AgentEvent) => void events.push(event);
const platform = currentPlatform();
const script = path.join(home, 'harmless.cjs');
const PAGES: SharedPage[] = [
  {
    id: 'page',
    name: 'Everyday',
    slots: [
      { id: 'tests', label: 'Tests', icon: { kind: 'glyph', name: 'play' }, color: 'mod', action: { type: 'command', command: `"${process.execPath}" "${script}" hidden-argument`, mode: 'background' } },
      { id: 'fails', label: 'Fails', icon: { kind: 'none' }, color: 'a', action: { type: 'command', command: `"${process.execPath}" "${script}" fail`, mode: 'background' } },
      null,
      { id: 'gone', label: 'Folder', icon: { kind: 'none' }, color: 'b', action: { type: 'open', path: path.join(home, 'hidden-folder') } },
    ],
  },
];
// A second page, with a key that takes a moment, for the test of a whole website.
if (process.env.SITE) PAGES.push({ id: 'more', name: 'Release', slots: [{ id: 'slow', label: 'Slow', icon: { kind: 'glyph', name: 'clock' }, color: 'c', action: { type: 'command', command: `"${process.execPath}" "${script}" slow`, mode: 'background' } }] });

loadConfig(home);
fs.writeFileSync(script, "console.log('4 tests passed');\nif (process.argv[2] === 'fail') process.exitCode = 3;\nif (process.argv[2] === 'slow') setTimeout(() => console.log('slept'), 1500);\n");
updateConfig(home, (c) => {
  c.name = 'Test computer';
  c.devices = [{ deviceId: 'phone', deviceName: 'My phone', linkKey: 'not-used', pairedAt: '', lastSeenAt: '' }];
});
writeOwnFile(home, 'deck.json', { version: 1, shares: [{ deviceId: 'phone', pages: PAGES }] });
// Kept only while a website is on the list, so it is put back once the first one is added.
let shared = false;

const read = () => loadConfig(home);
let deck: DeckAgent | null = null;
let server: AgentServer | null = null;
let yes = false;
const questions: string[] = [];
const update = (change: (config: AgentConfig) => void) => {
  const next = updateConfig(home, change);
  deck?.settingsChanged();
  return next;
};
const env = { ...process.env };
const ctx: BuildContext = { platform, home, env, hasTool: createToolLookup(env), terminal: 'Terminal', scratchDir: path.join(home, 'run'), newId: () => crypto.randomUUID() };
const { SITE, SITE_AT } = process.env;
const siteFetch: typeof fetch = async (url, init) => {
  const at = String(url);
  if (!SITE || !SITE_AT?.startsWith('http://127.0.0.1:') || !at.startsWith(`${SITE}/`)) throw new Error('This test agent calls no website.');
  return fetch(SITE_AT + at.slice(SITE.length), init);
};
const siteKeys = new SiteKeys({ home, config: read, changed: () => server?.broadcast('apps.changed', {}), log, fetch: siteFetch });
const catalog = new AppCatalog(async () => [], undefined, () => siteKeys.entries());
await catalog.rescan();
const opened: string[] = [];
const refuse = async (plan: unknown) => {
  // The one thing that is allowed: a page of the website of the test, and it is only written down.
  const page = SITE ? JSON.stringify(plan).match(new RegExp(`"(${SITE.replaceAll('.', '\\.')}/[^"]*)"`))?.[1] : undefined;
  if (page) return void opened.push(page);
  throw new Error('This test agent opens no program.');
};
const runner = new ActionRunner({ ctx, actions: { macos: macActions, windows: windowsActions, linux: linuxActions }[platform], catalog, executor: { execute: refuse }, runBackground: runBackgroundCommand, log, siteKeys });
const icons = { icons: async () => ({}) } as unknown as IconService;
const work = new WorkRecipes({ home, config: read, catalog, runner, dryRun: false, log });
const makeDeck = () => new DeckAgent({ home, platform, config: read, catalog, icons, runner, work, siteKeys, log, emit, ask: async (q) => (questions.push(`${q.site} ${q.key}`), yes) });
const pairing = new Pairing({ load: read, update, newPin: generatePin, newPairSecret: generatePairSecret });
pairing.closeWindow();
const control = new WebsiteControl({
  config: read,
  update,
  catalog,
  commandKeys: () => deck?.commandKeys() ?? [],
  phoneKeys: (site) => siteKeys.countOf(site),
  openPairing: (site) => pairing.openWindow(undefined, site),
  closePairing: () => pairing.closeWindow(),
  dropUnpaired: () => void server?.dropUnpaired(),
  changed: () => emit({ type: 'websites.changed' }),
});

async function listen(): Promise<void> {
  deck = makeDeck();
  server = new AgentServer({
    agentInfo: { agentId: read().agentId, name: read().name, platform, version: '0.6.0', protocol: PROTOCOL_VERSION, features: [DECK_FEATURE, WORK_FEATURE, SITE_KEYS_FEATURE] },
    port,
    home,
    platform,
    pairing,
    linkKey: loadLinkKey(home),
    catalog,
    icons,
    runner,
    focus: { clientConnected() {}, clientDisconnected() {}, current: async () => ({ supported: false, appId: null, name: '' }) } as unknown as FocusTracker,
    vaults: {} as VaultStore,
    deck,
    websites: () => allowedWebsites(read()),
    onWebsiteRefused: (origin) => control.refused(origin),
    log,
    emit,
  });
  await server.listen();
}

const orders: Record<string, (order: Record<string, string>) => unknown> = {
  add: async ({ site }) => {
    const added = control.add(site!);
    if (!shared) {
      // What a phone would send now that a website is allowed.
      shared = true;
      writeOwnFile(home, 'deck.json', { version: 1, shares: [{ deviceId: 'phone', pages: PAGES }] });
      await server?.close();
      await listen();
    }
    return added;
  },
  remove: ({ site }) => control.remove(site!),
  pin: ({ site }) => control.showPin(site!).pin,
  folder: ({ path: folder }) => control.addFolder(folder!),
  mark: ({ label }) => control.setAskFirst(deck!.commandKeys().find((k) => k.label === label)!.id, true),
  answer: (order) => ((yes = order.yes === 'yes'), questions),
  view: () => control.view(),
  apps: () => catalog.list(),
  // What the phone sends for a key "Open an app".
  phone: ({ name }) => runner.run({ action: { type: 'launch', appId: siteKeys.entries().find((app) => app.name === name)!.id, appName: name } }),
  opened: () => opened,
  log: () => events.filter((e) => e.type === 'action.started').map((e) => ({ site: e.site, title: e.title, detail: e.detail })),
};

await listen();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  void (async () => {
    const order = JSON.parse(line) as Record<string, string>;
    try {
      console.log(JSON.stringify({ ok: true, result: (await orders[order.do!]!(order)) ?? null }));
    } catch (err) {
      console.log(JSON.stringify({ ok: false, error: (err as Error).message }));
    }
  })();
}).on('close', () => process.exit(0));
console.log(JSON.stringify({ ok: true, result: 'ready' }));

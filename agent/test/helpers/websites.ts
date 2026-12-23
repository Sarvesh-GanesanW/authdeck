/** An agent server with the whole website side (list, deck, recipes) over an in-memory agent.json and a runner that only writes down what it was asked to do. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ActionRunner } from '../../src/actions/runner';
import { AppCatalog } from '../../src/apps/catalog';
import type { InstalledApp } from '../../src/apps/types';
import type { AgentConfig } from '../../src/config';
import { WebsiteControl } from '../../src/deck/control';
import { DeckAgent, type AskHere } from '../../src/deck/deckAgent';
import type { AgentEvent } from '../../src/events';
import type { FocusTracker } from '../../src/focus';
import type { IconService } from '../../src/icons/service';
import type { LinkKeyPair } from '../../src/link/keys';
import { allowedWebsites, type Pairing } from '../../src/pairing';
import { DECK_FEATURE, ENV_FEATURE, FILE_TRANSFER_FEATURE, PROTOCOL_VERSION, SITE_KEYS_FEATURE, WORK_FEATURE, type FileEvents, type SharedKey, type SharedPage } from '../../src/protocol';
import { AgentServer } from '../../src/server';
import type { FileLinkPort } from '../../src/transfer/service';
import { SiteKeys } from '../../src/deck/siteKeys';
import type { VaultStore } from '../../src/vaultStore';
import { WorkRecipes } from '../../src/work/recipes';
import { LinkedDevice, connectDevice, newDeviceKey, pairByPin, pairByQr } from './link';
import { agentLinkKey, testConfig, testPairing } from './server';

export const SITE = 'https://groundwork.test';
export const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export const tempDir = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `authdeck-${name}-`));

export interface WebsiteServer {
  server: AgentServer;
  pairing: Pairing;
  port: number;
  home: string;
  linkKey: LinkKeyPair;
  control: WebsiteControl;
  config: () => AgentConfig;
  events: AgentEvent[];
  logLines: string[];
  /** Every call of the action runner: the only way anything on the computer could be done. */
  ran: { action?: unknown; cwd?: unknown }[];
  /** Any use of the vault, the app list, the folder list or env sets by anyone. */
  touched: string[];
  /** What the runner answers next; throw to fail. */
  answer: { run: () => Promise<{ durationMs: number; exitCode?: number; output?: string; note?: string }> };
  /** What an offered key would open or say, and the calls it made to its website. */
  siteKeys: SiteKeys;
  calls: { url: string; init: RequestInit }[];
  /** What the website answers to a pressed key. */
  site: { answer: () => Response };
  phone: (deviceId?: string, key?: LinkKeyPair) => Promise<LinkedDevice>;
  /** Adds the website, opens its PIN and pairs a browser there. Resolves with its open session. */
  browser: (site?: string, key?: LinkKeyPair) => Promise<{ session: LinkedDevice; key: LinkKeyPair }>;
  advance: (ms: number) => void;
  /** The computer offers a file to a device, as file transfer does. */
  sendFileEvent: (deviceId: string, data: FileEvents['file.offered']) => void;
}

/** Fails loudly, by name, when anything on it is used. */
function tripwire(name: string, touched: string[]): never {
  return new Proxy({}, {
    get: (_target, property) => (property === 'then' ? undefined : (...args: unknown[]) => {
      void args;
      touched.push(`${name}.${String(property)}`);
      return [];
    }),
  }) as never;
}

export async function startWebsiteServer(options: { ask?: AskHere; apps?: InstalledApp[]; askTimeoutMs?: number; runner?: ActionRunner } = {}): Promise<WebsiteServer> {
  let now = Date.now();
  const home = tempDir('websites');
  const events: AgentEvent[] = [];
  const logLines: string[] = [];
  const ran: WebsiteServer['ran'] = [];
  const touched: string[] = [];
  const answer: WebsiteServer['answer'] = { run: async () => ({ durationMs: 1 }) };
  const store = testPairing(testConfig());
  const log = (line: string) => logLines.push(line);
  const emit = (event: AgentEvent) => events.push(event);
  const calls: WebsiteServer['calls'] = [];
  const site: WebsiteServer['site'] = { answer: () => Response.json({}) };
  const siteKeys = new SiteKeys({ home, config: store.config, changed: () => server?.broadcast('apps.changed', {}), log, fetch: async (url, init) => (calls.push({ url: String(url), init: init! }), site.answer()) });
  const catalog = new AppCatalog(async () => options.apps ?? [], undefined, () => siteKeys.entries());
  await catalog.rescan();
  const list = catalog.list.bind(catalog);
  const runner = options.runner ?? ({ run: async (params: { action?: unknown; cwd?: unknown }) => (ran.push(params), answer.run()) } as unknown as ActionRunner);
  let deck: DeckAgent | null = null;
  let server: AgentServer | null = null;
  const update = (change: (config: AgentConfig) => void) => {
    const next = store.config();
    change(next);
    store.setConfig(next);
    deck?.settingsChanged();
    return store.config();
  };
  const icons = { icons: async (apps: Map<string, unknown>) => Object.fromEntries([...apps.keys()].map((id) => [id, { mime: 'image/png', data: 'AAAA' }])) } as unknown as IconService;
  const work = new WorkRecipes({ home, config: store.config, catalog: { snapshot: () => catalog.snapshot(), list } as unknown as AppCatalog, runner, dryRun: false, log });
  deck = new DeckAgent({ home, platform: 'windows', config: store.config, catalog, icons, runner, work, siteKeys, ask: options.ask, log, emit, now: () => now, askTimeoutMs: options.askTimeoutMs });
  const control = new WebsiteControl({
    config: store.config,
    update,
    catalog,
    commandKeys: () => deck!.commandKeys(),
    phoneKeys: (origin) => siteKeys.countOf(origin),
    openPairing: (site) => store.pairing.openWindow(undefined, site),
    closePairing: () => store.pairing.closeWindow(),
    dropUnpaired: () => void server?.dropUnpaired(),
    changed: () => emit({ type: 'websites.changed' }),
    now: () => now,
  });
  const linkKey = agentLinkKey();
  let files: FileLinkPort | null = null;
  // The server's own way to the list of programs is watched, as is everything else a website may never reach.
  const watchedCatalog = new Proxy(catalog, {
    get(target, property) {
      if (property === 'list' || property === 'get') touched.push(`catalog.${property}`);
      const value = Reflect.get(target, property) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  server = new AgentServer({
    agentInfo: { agentId: 'agent', name: 'Mac', platform: 'windows', version: '0.6.0', protocol: PROTOCOL_VERSION, features: [ENV_FEATURE, DECK_FEATURE, WORK_FEATURE, SITE_KEYS_FEATURE, FILE_TRANSFER_FEATURE] },
    port: 0,
    home,
    platform: 'windows',
    pairing: store.pairing,
    linkKey,
    catalog: watchedCatalog,
    icons,
    runner,
    focus: {
      clientConnected: () => touched.push('focus.connected'),
      clientDisconnected: () => touched.push('focus.disconnected'),
      current: async () => (touched.push('focus.current'), { supported: true, appId: 'secret-app', name: 'Secret app' }),
    } as unknown as FocusTracker,
    vaults: tripwire('vaults', touched) as VaultStore,
    env: { bind() {}, peerGone: () => touched.push('env.peerGone'), deviceUnpaired() {}, handleLink: async (_peer, method) => (touched.push(method), {}) },
    files: {
      bind: (port) => (files = port),
      handleLink: async (_deviceId, method) => (touched.push(method), {}),
      deviceSignedIn: (deviceId) => void touched.push(`files.signedIn ${deviceId}`),
      deviceUnpaired() {},
    },
    deck,
    websites: () => allowedWebsites(store.config()),
    onWebsiteRefused: (origin) => control.refused(origin),
    log,
    emit,
    now: () => now,
  });
  const port = await server.listen();
  const keys = new Map<string, LinkKeyPair>();
  const phone = async (deviceId = 'phone', own?: LinkKeyPair) => {
    const key = own ?? keys.get(deviceId) ?? keys.set(deviceId, newDeviceKey()).get(deviceId)!;
    const window = store.pairing.openWindow();
    return pairByQr(port, linkKey.public, window.pairSecret, key, { deviceId, deviceName: deviceId });
  };
  const browser = async (site = SITE, key = newDeviceKey()) => {
    control.add(site);
    const { pin } = control.showPin(site);
    const ws = { origin: site, headers: { 'user-agent': CHROME } };
    (await pairByPin(port, pin, key, { deviceId: 'anything', deviceName: 'Phone of the owner' }, { ws })).raw.close();
    return { session: await connectDevice(port, key, linkKey.public, { ws }), key };
  };
  const sendFileEvent: WebsiteServer['sendFileEvent'] = (deviceId, data) => files!.sendTo(deviceId, { event: 'file.offered', data });
  return { server, pairing: store.pairing, sendFileEvent, port, home, linkKey, control, config: store.config, events, logLines, ran, touched, answer, siteKeys, calls, site, phone, browser, advance: (ms) => (now += ms) };
}

export const key = (id: string, label: string, action: SharedKey['action'], extra: Partial<SharedKey> = {}): SharedKey => ({ id, label, icon: { kind: 'glyph', name: 'play' }, color: 'mod', action, ...extra });

/** A page with a key of every kind, each holding something a website must never see. */
export const PAGES: SharedPage[] = [
  {
    id: 'p1',
    name: 'Every kind',
    cwd: 'C:\\hidden\\folder',
    slots: [
      key('k-command', 'Tests', { type: 'command', command: 'npm run hidden-command', mode: 'background', cwd: 'C:\\hidden\\cwd' }),
      key('k-terminal', '', { type: 'command', command: 'hidden-terminal --token', mode: 'terminal' }),
      null,
      key('k-launch', 'Editor', { type: 'launch', appId: 'win:lnk:C:\\hidden\\editor.lnk', appName: 'Hidden editor' }, { icon: { kind: 'app', appId: 'win:lnk:C:\\hidden\\editor.lnk' } }),
      key('k-url', '', { type: 'url', url: 'https://hidden.test/secret-link' }),
      key('k-open', '', { type: 'open', path: 'C:\\hidden\\file.txt' }),
      key('k-hotkey', 'Save', { type: 'hotkey', modifiers: ['mod'], key: 's' }),
      key('k-text', 'Typed', { type: 'text', text: 'hidden-text-password' }),
      key('k-secret', 'Code', { type: 'text', text: '123123', secret: true }),
      key('k-paste', 'Paste', { type: 'hotkey', modifiers: ['mod'], key: 'v' }),
      key('k-macro', 'Release', { type: 'macro', steps: [{ action: { type: 'command', command: 'hidden-macro-command', mode: 'terminal' }, delayMs: 5 }, { action: { type: 'url', url: 'https://hidden.test/two' }, delayMs: 0 }] }),
    ],
  },
];

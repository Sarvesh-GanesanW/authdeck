// Opens the window of AuthDeck Agent (desktop/src/renderer, as it is built) in a browser with
// made-up states, one for everything it can show, in light and in dark and in three window sizes.
// On each it looks for: words cut off or outside the window, things lying on each other, words and
// signs too pale, things too small to press, fonts that did not load and errors. Then it presses
// every button of every state and reads what the window asked the main process to do. The page of
// licences is one of the states, with the text the build ships.
//
//   node tools/try-window.mjs                    everything (builds the window first)
//   node tools/try-window.mjs --only pairing     states whose name has this in it
//
// No agent and no Electron start: `window.authdeck` is a stand-in with the functions the preload
// script names, which only writes down what was called. Nothing leaves this computer, and no window
// opens. With --pictures docs/screenshots it only takes the two pictures of the README, otherwise it
// takes none. It needs an installed Chrome and playwright-core, as tools/try-look.mjs.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { audit } from './look-audit.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = path.join(root, 'desktop');
const only = process.argv.indexOf('--only') > 0 ? process.argv[process.argv.indexOf('--only') + 1] : undefined;

const pictures = process.argv.indexOf('--pictures') > 0 ? process.argv[process.argv.indexOf('--pictures') + 1] : undefined;

const PORT = 8764;
const PATIENCE = 20_000;
/** A window worked with a mouse: nothing to press is lower or narrower than this. */
const PRESS = 32;
/** The smallest the window can be made, the size it opens at, and a large one. */
const SIZES = [
  { width: 680, height: 500 },
  { width: 760, height: 600 },
  { width: 1440, height: 900 },
];
const SCHEMES = ['light', 'dark'];
/** The room the window buttons take from the header on Windows. */
const WINDOW_BUTTONS = 150;

const problems = new Map();
let looks = 0;
let steps = 0;
const problem = (where, look, text) => {
  const line = `${where}: ${text}`;
  problems.set(line, (problems.get(line) ?? new Set()).add(look));
};
const expect = (condition, where, look, text) => {
  steps++;
  if (!condition) problem(where, look, text);
};

// The states

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const KEY_WORDS = ['amber', 'orbit', 'tulip', 'canyon', 'velvet', 'harbor'];

/** Looks like a QR code: three corner squares and a scatter of modules. It encodes nothing. */
function madeUpQr(size = 29) {
  const squares = [];
  const corner = (x, y) => x < 7 && y < 7 && (x % 6 === 0 || y % 6 === 0 || (x > 1 && x < 5 && y > 1 && y < 5));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inCorner = (x < 8 && y < 8) || (x >= size - 8 && y < 8) || (x < 8 && y >= size - 8);
      const dark = inCorner ? corner(x, y) || corner(size - 1 - x, y) || corner(x, size - 1 - y) : (x * 7 + y * 13 + x * y) % 3 === 0;
      if (dark) squares.push(`M${x} ${y}h1v1h-1z`);
    }
  }
  return { size, path: squares.join('') };
}

function states(now) {
  const running = (over = {}) => ({
    state: 'running',
    port: 8790,
    hosts: ['192.0.2.20'],
    keyWords: KEY_WORDS,
    pairing: { pin: '482913', qr: madeUpQr(), closesAt: now + 599_000 },
    ...over,
  });
  const iso = (ago) => new Date(now - ago).toISOString();
  const device = (deviceId, deviceName, over = {}) => ({ deviceId, deviceName, form: 'phone', connected: false, lastSeenAt: iso(5 * MINUTE), needsRepair: false, ...over });
  const devices = [
    device('d1', 'Pixel 8', { connected: true }),
    device('d2', 'Kitchen tablet', { form: 'tablet' }),
    device('d3', 'Old phone', { form: undefined, lastSeenAt: iso(DAY) }),
    device('d4', 'iPad', { form: 'tablet', lastSeenAt: iso(9 * DAY) }),
  ];
  const action = (id, title, detail, outcome) => ({ kind: 'action', id, at: now - id * MINUTE, title, detail, outcome });
  const env = (ago, title, detail, text, tone) => ({ kind: 'env', at: now - ago * MINUTE, title, detail, outcome: { text, tone } });
  const failed = (code, message, hint, permission) => ({ state: 'failed', durationMs: 40, failure: { code, message, hint, permission } });
  const activity = [
    action(1, 'Dev server', 'npm run dev', { state: 'running' }),
    action(2, 'Status', 'git status', { state: 'done', durationMs: 340, exitCode: 0 }),
    action(3, 'Tests', 'npm test -- --watch=false', { state: 'done', durationMs: 75_000, exitCode: 1 }),
    action(4, 'Command palette', 'Ctrl+Shift+P', { state: 'done', durationMs: 12 }),
    env(5, 'Ran with acme-api', 'npm test with 12 variables', 'Inside the 15-min grant', 'ok'),
    env(6, 'Asked for acme-api', 'npm run dev', 'No device answered', 'warn'),
    env(7, 'Asked for acme-web', 'npm run build', 'Denied on Pixel 8', 'bad'),
    env(8, 'Grant for acme-api ended', 'Allowed on Pixel 8, used by npm run dev, npm test', 'Ended when the computer locked', 'idle'),
    action(9, 'Type the greeting', 'hello', failed('permission', 'macOS blocked the key press.', 'Allow it in System Settings.', 'accessibility')),
    action(10, 'Open terminal', 'Terminal', failed('permission', 'macOS blocked Terminal.', 'Allow it in System Settings.', 'automation')),
    action(11, 'Screenshot', 'Ctrl+Shift+4', failed('missing_tool', 'xdotool is not installed.', 'Install it.')),
    action(12, 'Docs', 'http://localhost:3000', failed('timeout', 'No answer in time.')),
    action(13, 'Editor', 'code .', failed('not_found', 'The app is not installed.')),
  ];
  const grant = (grantId, setName, endsIn, uses) => ({ grantId, setId: `set-${grantId}`, setName, path: `/code/${setName}/.authdeck/${setName}.env`, startedAt: now + endsIn * MINUTE - 15 * MINUTE, endsAt: now + endsIn * MINUTE, by: 'Pixel 8', uses });
  const MB = 1_000_000;
  const file = (ago, name, over = {}) => ({ rowId: `t${ago}`, at: now - ago * MINUTE, direction: 'send', deviceName: 'Pixel 8', name, size: 96 * MB, bytesDone: 0, bytesPerSecond: 0, state: 'waiting', deviceConnected: true, reason: null, canShow: false, ...over });
  const transfers = [
    file(20, 'build-arm64.apk', { state: 'moving', bytesDone: 41 * MB, bytesPerSecond: 12 * MB }),
    file(21, 'IMG_4031.MOV', { direction: 'receive', state: 'moving', size: 1840 * MB, bytesDone: 3 * MB }),
    file(22, 'notes.md', { size: 18_400 }),
    file(23, 'slides.pdf', { deviceName: 'Kitchen tablet', deviceConnected: false }),
    file(24, 'photo.jpg', { direction: 'receive', state: 'done', size: 6 * MB, bytesDone: 6 * MB, canShow: true }),
    file(25, 'old-photo.jpg', { direction: 'receive', state: 'done', size: 6 * MB, bytesDone: 6 * MB }),
    file(26, 'invoice.pdf', { state: 'done', size: 184_000, bytesDone: 184_000 }),
    file(27, 'archive.zip', { state: 'failed', reason: 'Pixel 8 declined it' }),
    file(28, 'dataset.parquet', { direction: 'receive', state: 'failed', reason: "This computer doesn't have room for it" }),
    file(29, 'draft.txt', { state: 'cancelled', reason: 'Cancelled on this computer' }),
  ];
  const deck = (over = {}) => device('d9', 'Workbench', { form: 'computer', connected: true, ...over });
  const runners = {
    macos: { current: 'Terminal', choices: [{ value: 'Terminal', label: 'Terminal' }, { value: 'iTerm', label: 'iTerm' }] },
    windows: { current: 'pwsh', choices: [{ value: 'cmd', label: 'Command Prompt' }, { value: 'powershell', label: 'Windows PowerShell' }, { value: 'pwsh', label: 'PowerShell 7' }] },
  };
  const base = (over = {}) => ({
    platform: 'windows',
    version: '0.6.1',
    computerName: 'Workbench',
    agent: running(),
    devices: [],
    activity: [],
    grants: [],
    cliPath: { state: 'installed', location: 'C:\\Users\\sam\\AppData\\Local\\AuthDeck\\bin', onPath: true },
    startAtSignIn: false,
    commandRunner: runners.windows,
    needsAccessibility: false,
    pairingRequested: false,
    transfers: [],
    receivers: [],
    receiveDir: { short: '~/Downloads/AuthDeck', full: 'C:\\Users\\sam\\Downloads\\AuthDeck' },
    websites: { websites: [], asked: [], folders: [], editors: [], commandKeys: [] },
    websitePin: null,
    connectedBrowsers: [],
    websitesRequested: false,
    ...over,
  });
  const paired = (over = {}) => base({ devices, activity, receivers: [{ deviceId: 'd1', deviceName: 'Pixel 8', connected: true }], startAtSignIn: true, ...over });
  const mac = (over = {}) => paired({ platform: 'macos', commandRunner: runners.macos, cliPath: { state: 'absent', location: '/usr/local/bin/authdeck' }, ...over });
  const long = 'Living room tablet that belongs to the whole team and has a very long name';
  const cli = (cliPath) => paired({ cliPath });
  const browser = (deviceId, name, ago = 5 * MINUTE) => ({ deviceId, name, pairedAt: iso(9 * DAY), lastSeenAt: iso(ago) });
  const site = (origin, browsers = [], phoneKeys = 0) => ({ origin, browsers, phoneKeys });
  const editors = [{ id: 'code', name: 'Visual Studio Code' }, { id: 'zed', name: 'Zed' }];
  const folders = [{ number: 1, name: 'garden', path: 'C:\\Users\\sam\\code\\garden' }, { number: 2, name: 'kitchen', path: 'C:\\Users\\sam\\code\\kitchen', editorId: 'zed' }];
  const commandKey = (id, label, command, over = {}) => ({ id, label, page: 'Everyday', from: 'Pixel 8', command, asks: false, askedByDevice: false, ...over });
  const commandKeys = [commandKey('k1', 'Tests', 'npm test'), commandKey('k2', 'Deploy', 'npm run deploy', { asks: true, askedByDevice: true }), commandKey('k3', 'Clean up', 'git clean -fdx', { asks: true })];
  const websites = (view = {}, over = {}) => paired({ websitesRequested: true, websites: { websites: [], asked: [], folders: [], editors, commandKeys: [], ...view }, ...over });
  const WORK = 'https://work.example.com';
  const pin = (origin) => ({ site: origin, pin: '739204', closesAt: now + 599_000 });

  return {
    starting: base({ agent: { state: 'starting' } }),
    'port in use': base({ agent: { state: 'port-in-use', port: 8790 } }),
    failed: base({ agent: { state: 'failed', message: 'Could not read the settings file. Check that your home folder can be written to, then try again.' } }),
    'failed, long message': base({
      agent: { state: 'failed', message: `EACCES: permission denied, open '/home/sam/${'a-rather-deep-folder/'.repeat(6)}config.json'. ${'Check the permissions of the folder. '.repeat(5)}` },
    }),
    pairing: base(),
    'pairing closed': base({ agent: running({ pairing: null }) }),
    'pairing without a network': base({ agent: running({ hosts: [] }) }),
    'pairing closed without a network': base({ agent: running({ hosts: [], pairing: null }), platform: 'linux', commandRunner: null }),
    'pairing again after the update': base({ platform: 'macos', devices: [device('d1', 'Pixel 8', { needsRepair: true }), device('d2', 'Kitchen tablet', { needsRepair: true, form: 'tablet' })] }),
    'pairing, long computer name': base({ computerName: 'Sams-MacBook-Pro-16-inch-from-the-studio.local', agent: running({ hosts: ['192.168.100.200'] }) }),
    'pairing another device': paired({ pairingRequested: true }),
    'paired, nothing run yet': paired({ activity: [] }),
    'paired, activity': paired(),
    'paired, mac': mac(),
    'paired, linux': paired({ platform: 'linux', commandRunner: null, cliPath: null }),
    'paired, one must pair again': paired({ devices: [...devices, device('d5', 'Work phone', { needsRepair: true })] }),
    'paired, waiting for permission': mac({ needsAccessibility: true }),
    'one grant': paired({ grants: [grant('g1', 'acme-api', 14, ['npm run dev'])] }),
    'three grants': paired({ grants: [grant('g1', 'acme-api', 4, ['npm run dev', 'npm test']), grant('g2', 'acme-web', 9, []), grant('g3', 'billing', 14, ['node seed.js'])] }),
    'permission and grants': mac({ needsAccessibility: true, grants: [grant('g1', 'acme-api', 4, []), grant('g2', 'acme-web', 9, [])] }),
    'long names': paired({
      computerName: 'Sams-MacBook-Pro-16-inch-from-the-studio.local',
      devices: [device('d1', long, { connected: true }), device('d2', `${long} 2`, { needsRepair: true })],
      activity: [action(1, 'Run the whole test suite of the billing service again', `npm --prefix services/billing run test -- ${'--grep invoices '.repeat(5)}`, { state: 'done', durationMs: 4200, exitCode: 0 }), env(2, 'Ran with the-billing-service-production-like-settings', 'npm test with 128 variables', 'Stopped before an answer', 'warn')],
      grants: [grant('g1', 'the-billing-service-production-like-settings', 14, ['npm --prefix services/billing run dev'])],
    }),
    'files, every state': paired({ transfers, activity: activity.slice(0, 2) }),
    'files, mac': mac({ transfers }),
    'files, long name': paired({ activity: [], transfers: [file(1, `Meeting recording, all hands ${'and the discussion afterwards '.repeat(4)}final.mov`, { state: 'moving', bytesDone: 41 * MB, bytesPerSecond: 12 * MB }), file(2, `${'a-long-name-'.repeat(12)}.zip`, { direction: 'receive', state: 'done', canShow: true })] }),
    'files, nobody to send to': paired({ receivers: [] }),
    'files are off': paired({ receivers: [], receiveDir: null }),
    'the deck beside phones': paired({ devices: [deck(), ...devices] }),
    'only the deck': paired({ devices: [deck()], receivers: [], activity: [] }),
    'the deck must pair again': paired({ devices: [deck({ connected: false, needsRepair: true }), ...devices] }),
    'many devices': paired({ devices: Array.from({ length: 14 }, (_, i) => device(`d${i}`, `Test phone ${i + 1}`)) }),
    'command not on the PATH': cli({ state: 'absent', location: '/usr/local/bin/authdeck' }),
    'command not on the PATH yet': cli({ state: 'installed', location: '/home/sam/.local/bin/authdeck', onPath: false }),
    'command needs fixing': cli({ state: 'stale', location: '/usr/local/bin/authdeck' }),
    'command name taken': cli({ state: 'taken', location: '/usr/local/bin/authdeck' }),
    'websites, none yet': websites(),
    'websites, none yet and no phone': websites({}, { devices: [], receivers: [], activity: [] }),
    'websites, one asked and was refused': websites({ asked: [WORK] }),
    'websites, the PIN': websites({ websites: [site(WORK)], folders }, { websitePin: pin(WORK) }),
    'websites, the PIN for one more browser': websites({ websites: [site(WORK, [browser('web:1', 'Chrome')]), site('https://notes.example.com')], folders }, { websitePin: pin(WORK), connectedBrowsers: ['web:1'] }),
    'websites, the PIN on a Mac': websites({ websites: [site(WORK)], folders }, { platform: 'macos', commandRunner: runners.macos, websitePin: pin(WORK) }),
    'websites, one browser': websites({ websites: [site(WORK, [browser('web:1', 'Chrome')], 1)], folders, commandKeys }, { connectedBrowsers: ['web:1'] }),
    'websites, several browsers': websites({ websites: [site(WORK, [browser('web:1', 'Chrome'), browser('web:2', 'Edge', DAY), browser('web:3', 'Firefox', 9 * DAY)], 4), site('http://localhost:3000', [browser('web:4', 'Chrome', 2 * HOUR)])], asked: ['https://other.example.com'], folders, commandKeys }, { connectedBrowsers: ['web:1'] }),
    'websites, a browser taken away': websites({ websites: [site(WORK)], folders, commandKeys }),
    'websites, ask here first': websites({ websites: [site(WORK, [browser('web:1', 'Chrome')])], commandKeys: [...commandKeys, ...Array.from({ length: 9 }, (_, i) => commandKey(`m${i}`, `Script ${i + 1}`, `node scripts/${i + 1}.mjs`))] }, { connectedBrowsers: ['web:1'] }),
    'websites, no editor found': websites({ websites: [site(WORK, [browser('web:1', 'Chrome')])], folders, editors: [] }),
    'websites, long names': websites({
      websites: [site(`https://${'a-very-long-name-of-a-company-'.repeat(4)}work.example.com:8443`, [browser('web:1', 'Chrome')], 12)],
      asked: [`https://${'another-long-name-'.repeat(8)}.example.com`],
      folders: [{ number: 1, name: `the-whole-platform-${'with-everything-'.repeat(5)}in-it`, path: `C:\\Users\\sam\\${'a-rather-deep-folder\\'.repeat(8)}garden` }],
      editors: [{ id: 'code', name: 'Visual Studio Code Insiders, exploration build' }],
      commandKeys: [commandKey('k1', `Run ${'the whole test suite '.repeat(5)}`, 'npm test -- --grep invoices '.repeat(8)), commandKey('k2', 'Deploy', 'npm run deploy', { asks: true, askedByDevice: true, from: long })],
    }),
    'a website pressed a key': paired({ activity: [{ ...activity[1], id: 90, deviceName: 'Chrome', site: WORK }, { ...activity[2], id: 91, deviceName: 'Chrome', site: `https://${'a-very-long-name-'.repeat(8)}example.com` }, ...activity] }),
    'ready on a long address': paired({ agent: running({ hosts: ['192.168.100.200'] }), activity: [] }),
  };
}

/** Words of these states that are too long for their place; each must then say itself in full on hover. */
const MAY_CUT = {
  'files, long name': [/^Meeting recording/, /^a-long-name/],
  'websites, long names': [/^https:/, /^the-whole-platform/, /^C:/, /^Visual Studio Code Insiders/, /^Run the whole/, /^npm /, /^Set on Living/, /^One browser/],
  'a website pressed a key': [/^npm /],
  'long names': [/Living room/, /npm /, /billing/, /Run the whole/, /Ran with/],
};

// The window, built and served

function findPlaywright() {
  if (process.env.PLAYWRIGHT_CORE) return process.env.PLAYWRIGHT_CORE;
  const beside = path.join(root, '..');
  for (const project of ['.', ...fs.readdirSync(beside)]) {
    for (const part of ['.', 'app']) {
      const folder = path.join(beside, project, part, 'node_modules', 'playwright-core');
      if (fs.existsSync(path.join(folder, 'package.json'))) return folder;
    }
  }
  throw new Error('playwright-core was not found. Set PLAYWRIGHT_CORE to its folder.');
}

function build() {
  const done = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: desktopDir, encoding: 'utf8' });
  if (done.status !== 0) throw new Error(`The window did not build:\n${done.stdout}\n${done.stderr}`);
  return path.join(desktopDir, 'out', 'renderer');
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ttf': 'font/ttf' };

function serve(folder) {
  const server = http.createServer((req, res) => {
    const wanted = path.join(folder, decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname));
    if (!wanted.startsWith(folder) || !fs.existsSync(wanted) || !fs.statSync(wanted).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(wanted)] ?? 'application/octet-stream' });
    fs.createReadStream(wanted).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

/** The functions the preload script gives the window, so the stand-in has those and no others. */
function preloadNames() {
  const source = fs.readFileSync(path.join(desktopDir, 'src', 'preload', 'preload.ts'), 'utf8');
  const body = source.slice(source.indexOf('const api'), source.indexOf('contextBridge.exposeInMainWorld'));
  return [...body.matchAll(/^ {2}(\w+)[:(]/gm)].map((m) => m[1]);
}

/** Runs in the page before the window's script. */
function standIn({ names, licences }) {
  window.__calls = [];
  window.__violations = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
  window.authdeck = Object.fromEntries(
    names.map((name) => [
      name,
      name === 'onState' ? (listener) => (window.__push = listener) : (...args) => {
            window.__calls.push([name, ...args]);
            // The questions with an answer: what is wrong with the address (or nothing), and the licences.
            if (name === 'readLicences') return Promise.resolve(window.__unreadable ? null : licences);
            return name === 'addWebsite' ? Promise.resolve(window.__wrong ?? null) : undefined;
          },
    ]),
  );
}

async function open(browser, size, scheme, bypassCSP) {
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: pictures ? 2 : 1, colorScheme: scheme, bypassCSP });
  const page = await context.newPage();
  page.setDefaultTimeout(PATIENCE);
  const look = `${size.width}x${size.height}, ${scheme}`;
  page.on('pageerror', (e) => problem('the window', look, `error: ${e.message.split('\n')[0]}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problem('the window', look, `console: ${m.text().slice(0, 240)}`);
  });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.host === `127.0.0.1:${PORT}`) return route.continue();
    problem('the window', look, `asks another computer: ${url.origin}`);
    return route.abort();
  });
  await page.addInitScript(standIn, { names: preloadNames(), licences: fs.readFileSync(path.join(desktopDir, 'THIRD-PARTY-LICENCES.txt'), 'utf8') });
  return { context, page, look };
}

/** Loads the window afresh and hands it one state. */
async function show(page, state) {
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof window.__push === 'function');
  await page.evaluate((value) => window.__push(value), state);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

// Looking

async function lookAt(page, name, look, state) {
  await show(page, state);
  if (name === LICENCES) await openLicences(page);
  if (state.platform === 'windows') await page.addStyleTag({ content: `.app .titlebar{padding-right:${WINDOW_BUTTONS}px!important}` });
  const found = new Set();
  const cut = (MAY_CUT[name] ?? []).map(String);
  // The page of licences is very long: its first screens stand for all of it.
  for (let part = 0; part < (name === LICENCES ? 3 : 10); part++) {
    const { problems: seen, more } = await page.evaluate(audit, { first: part === 0, cut, press: PRESS });
    for (const text of seen) found.add(text);
    looks++;
    if (!more) break;
  }
  await page.evaluate(audit, { back: true });
  for (const text of found) problem(name, look, text);

  const facts = await page.evaluate(() => ({
    fonts: [...document.fonts].filter((f) => f.status === 'error').map((f) => `${f.family} ${f.weight}`),
    geist: document.fonts.check('400 13px Geist') && document.fonts.check('500 13px Geist'),
    // Words that end in an ellipsis without the whole of them on hover.
    unsaid: [...document.querySelectorAll('*')]
      .filter((e) => getComputedStyle(e).textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth + 1 && !e.closest('[title]'))
      .map((e) => e.textContent.slice(0, 60)),
    sideways: document.documentElement.scrollWidth > innerWidth || document.getElementById('view').scrollWidth > document.getElementById('view').clientWidth,
    header: [...document.querySelectorAll('.titlebar > *')].filter((e) => e.getBoundingClientRect().width > 0).every((e) => e.getBoundingClientRect().right <= innerWidth),
    footer: [...document.querySelectorAll('#footer > *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 0.5),
    empty: document.getElementById('view').textContent.trim() === '',
    // How far the pairing view reaches below the window.
    hidden: Math.max(0, ...[...document.querySelectorAll('.pair')].map((e) => e.scrollHeight - e.clientHeight)),
  }));
  expect(facts.fonts.length === 0 && facts.geist, name, look, `a font did not load: ${facts.fonts.join(', ')}`);
  expect(facts.unsaid.length === 0, name, look, `cut off with nothing on hover: ${facts.unsaid.join(' | ')}`);
  expect(!facts.sideways, name, look, 'the window scrolls sideways');
  expect(facts.header, name, look, 'the header is wider than the window');
  expect(facts.footer, name, look, 'the footer is wider than the window');
  expect(!facts.empty, name, look, 'nothing is shown');
  // Only the note about pairing again may push the end of the pairing view below a small window.
  if (!name.includes('again')) expect(facts.hidden === 0, name, look, `the pairing view needs ${facts.hidden} px of scrolling`);
}

// The page of licences

const LICENCES = 'licences';

async function openLicences(page) {
  await page.locator('[data-focus-key="licences"]').click();
  await page.locator('.licences h3').first().waitFor();
}

/** It opens, says who made what, stays where it was read to while states come, and Done leaves it. */
async function licencesBehaviour(page, look, all) {
  const where = 'licences';
  await show(page, all['paired, activity']);
  await openLicences(page);
  expect(await page.getByRole('region', { name: 'Licences' }).isVisible(), where, look, 'the page is not named for screen readers');
  expect((await page.getByRole('heading', { name: 'What is included' }).count()) === 1, where, look, 'the list of what is included has no heading');
  expect(await page.evaluate(() => document.activeElement?.classList.contains('licences')), where, look, 'the keyboard does not reach the page');
  expect(await page.getByRole('button', { name: 'Done' }).isVisible(), where, look, 'there is no way back');
  const top = () => page.locator('.licences').evaluate((e) => e.scrollTop);
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => document.querySelector('.licences').scrollTop > 0);
  // The keyboard scrolls smoothly: wait for it to come to rest.
  await page.waitForFunction(() => new Promise((done) => {
    const e = document.querySelector('.licences');
    const was = e.scrollTop;
    setTimeout(() => done(e.scrollTop === was), 200);
  }));
  await page.locator('.licences').evaluate((e) => (e.scrollTop = 900));
  await page.evaluate((value) => window.__push(value), all['files, every state']);
  expect((await top()) === 900, where, look, `a new state moves the page to ${await top()}`);
  await page.getByRole('button', { name: 'Done' }).click();
  expect((await page.locator('.licences').count()) === 0, where, look, 'Done does not leave the page');
  expect(await page.evaluate(() => document.activeElement?.dataset.focusKey === 'licences'), where, look, 'the focus does not go back to the button');
  await openLicences(page);
  expect((await top()) === 0, where, look, 'the page opens in the middle');
  // It can be read when the agent did not start, too.
  await show(page, all.failed);
  await openLicences(page);
  expect((await page.locator('.licences h3').count()) > 10, where, look, 'there is no text when AuthDeck did not start');
  await show(page, all['paired, activity']);
  await page.evaluate(() => (window.__unreadable = true));
  await page.locator('[data-focus-key="licences"]').click();
  await page.getByText('This page could not be read.').waitFor();
  await page.evaluate((value) => window.__push(value), all['files, every state']);
  expect(await page.getByText('This page could not be read.').isVisible(), where, look, 'a new state takes the page away');
  // Asked for again, and there this time.
  await page.getByRole('button', { name: 'Done' }).click();
  await page.evaluate(() => (window.__unreadable = false));
  await openLicences(page);
  expect((await page.getByText('This page could not be read.').count()) === 0, where, look, 'the text is not asked for again');
}

// Pressing

/** What pressing the button with this key must ask for, given the state. */
function askedBy(focusKey, state) {
  if (focusKey === 'copy') return ['copyAddress'];
  if (focusKey === 'new-pin') return ['openPairing'];
  if (focusKey === 'pair-another') return ['setPairingRequested', true];
  if (focusKey === 'start-at-sign-in') return ['setStartAtSignIn', !state.startAtSignIn];
  if (focusKey === 'runner') return ['chooseCommandRunner', 'anchor'];
  if (focusKey === 'cli-path') return ['chooseCliPath', 'anchor'];
  if (focusKey === 'open-settings') return ['openAccessibilitySettings'];
  if (focusKey === 'retry') return ['retryStart'];
  if (focusKey === 'licences') return ['readLicences'];
  if (focusKey === 'end-all-grants') return ['endAllGrants'];
  if (focusKey === 'open-deck') return ['openDeck'];
  if (focusKey === 'reset-deck') return ['resetDeck'];
  if (focusKey === 'send-files') return ['pickFilesToSend'];
  if (focusKey === 'settings') return ['openSettings', 'anchor'];
  if (focusKey.startsWith('cancel-')) return ['cancelTransfer', focusKey.slice('cancel-'.length)];
  if (focusKey.startsWith('show-')) return ['showReceivedFile', focusKey.slice('show-'.length)];
  if (focusKey === 'back') return [state.websitesRequested ? 'setWebsitesRequested' : 'setPairingRequested', false];
  if (focusKey === 'websites') return ['setWebsitesRequested', true];
  if (focusKey === 'site-add') return ['addWebsite', ''];
  if (focusKey.startsWith('site-allow-')) return ['addWebsite', focusKey.slice('site-allow-'.length)];
  if (focusKey.startsWith('site-pin-')) return ['showWebsitePin', state.websitePin?.site === focusKey.slice('site-pin-'.length) ? null : focusKey.slice('site-pin-'.length)];
  if (focusKey.startsWith('site-remove-')) return ['removeWebsite', focusKey.slice('site-remove-'.length)];
  if (focusKey.startsWith('browser-remove-')) return ['removeBrowser', focusKey.slice('browser-remove-'.length)];
  if (focusKey === 'folder-add') return ['addProjectFolder'];
  if (focusKey.startsWith('folder-remove-')) return ['removeProjectFolder', Number(focusKey.slice('folder-remove-'.length))];
  if (focusKey.startsWith('folder-editor-')) return ['chooseEditor', Number(focusKey.slice('folder-editor-'.length)), 'anchor'];
  if (focusKey.startsWith('ask-')) return ['setAskFirst', focusKey.slice('ask-'.length), !state.websites.commandKeys.find((k) => `ask-${k.id}` === focusKey).asks];
  if (focusKey.startsWith('end-grant-')) return ['endGrant', focusKey.slice('end-grant-'.length)];
  if (focusKey.startsWith('unpair-')) return ['unpair', focusKey.slice('unpair-'.length)];
  return null;
}

/** Every button of every state does the one thing it is there for. */
async function pressAll(page, look, all) {
  const pressed = new Set();
  for (const [name, state] of Object.entries(all)) {
    await show(page, state);
    const keys = await page.evaluate(() =>
      [...document.querySelectorAll('button')].filter((b) => b.checkVisibility() && !b.disabled).map((b) => b.dataset.focusKey ?? b.id),
    );
    for (const focusKey of keys) {
      const target = page.locator(['back', 'settings', 'websites'].includes(focusKey) ? `#${focusKey}` : `[data-focus-key="${focusKey}"]`);
      await page.evaluate(() => (window.__calls.length = 0));
      await target.click();
      const calls = await page.evaluate(() => window.__calls);
      const wanted = askedBy(focusKey, state);
      const got = calls[0]?.map((arg) => (typeof arg?.left === 'number' && arg.bottom > 0 ? 'anchor' : arg));
      expect(!!wanted && calls.length === 1 && JSON.stringify(got) === JSON.stringify(wanted), name, look, `the button ${focusKey} asked for ${JSON.stringify(calls)}, not ${JSON.stringify(wanted)}`);
      pressed.add(focusKey.replace(/-(d|g|t)\d+$/, '').replace(/^(site-allow|site-pin|site-remove|browser-remove|folder-remove|folder-editor|ask)-.*$/, '$1'));
    }
  }
  return pressed;
}

/** What happens over time and with the keyboard. */
async function behaviour(page, look, all) {
  const where = 'behaviour';
  const calls = () => page.evaluate(() => window.__calls.map((c) => c[0]));
  const text = (selector) => page.locator(selector).first().textContent();

  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof window.__push === 'function');
  expect((await text('#status-text')) === 'Starting…', where, look, 'the header does not say that it is starting before the first state');
  expect((await calls()).length === 0, where, look, 'something is asked before anybody pressed');

  await show(page, all.pairing);
  expect((await text('#status-text')) === 'Waiting for a device', where, look, 'wrong status while pairing');
  const clock = await text('#pairing-clock');
  expect(/^Pairing open for \d+:\d\d$/.test(clock), where, look, `the pairing clock says "${clock}"`);
  await page.waitForFunction((was) => document.getElementById('pairing-clock').textContent !== was, clock);
  steps++;
  expect(await page.getByRole('group', { name: 'PIN 482 913' }).isVisible(), where, look, 'the PIN is not named for screen readers');
  expect(await page.getByRole('img', { name: 'Pairing QR code for Workbench' }).isVisible(), where, look, 'there is no QR code');
  await page.getByRole('button', { name: 'Copy address' }).click();
  expect(await page.getByRole('button', { name: 'Address copied' }).isVisible(), where, look, 'copying is not confirmed');
  await page.getByRole('button', { name: 'Copy address' }).waitFor();
  steps++;

  await show(page, all['pairing closed']);
  expect((await text('#pairing-clock')).startsWith('Pairing is closed.'), where, look, 'a closed pairing is not said');
  expect(!(await page.locator('#view').textContent()).includes('482'), where, look, 'an old PIN stays after pairing closed');
  expect(await page.getByRole('button', { name: 'Open pairing' }).isVisible(), where, look, 'a closed pairing cannot be opened');

  await show(page, all['pairing without a network']);
  expect((await page.getByRole('button', { name: 'Copy address' }).count()) === 0, where, look, 'there is a copy button with no address');
  expect((await page.locator('#view').textContent()).includes('Connect this computer to Wi-Fi or Ethernet'), where, look, 'a missing network is not said');

  // Words that must stay as they are.
  const words = {
    'pairing again after the update': 'AuthDeck now encrypts the connection, so Pixel 8, Kitchen tablet must pair once more. Keys and pages stay on the device.',
    'port in use': 'Another AuthDeck agent is probably running on this computer, for example the command-line agent started from a terminal. Quit it, then try again.',
    'paired, waiting for permission': 'macOS blocks key presses and typed text until you allow it. Opening apps, links and commands still works.',
    'paired, nothing run yet': 'Nothing yet. Press a key on your device, or drop files here to send them to it.',
    'only the deck': 'Nothing yet. Press a key on your device and it shows up here.',
    'files, every state': 'slides.pdfWaiting for Kitchen tablet',
    'one grant': 'Pixel 8 allowed it for 15 minutes. Used by npm run dev.',
    pairing: 'After pairing, the app shows the same words for Workbench.',
    'websites, none yet': 'No website may do that now.',
    'websites, one asked and was refused': 'Asked to show your deck and was refused',
    'websites, the PIN': 'Type this PIN on the website:',
    'websites, one browser': 'One browser, one key on your phone',
    'websites, several browsers': '3 browsers, 4 keys on your phone',
    'websites, a browser taken away': 'No browser connected yet',
    'websites, ask here first': 'this computer asks you before a website may press it.',
    'a website pressed a key': 'Pressed on https://work.example.com',
  };
  for (const [name, sentence] of Object.entries(words)) {
    await show(page, all[name]);
    expect((await page.locator('#view').textContent()).includes(sentence), name, look, `does not say "${sentence}"`);
  }

  await show(page, all['one grant']);
  const left = await text('.grant-left');
  expect(/^1[34]:\d\d left$/.test(left), where, look, `the grant says "${left}"`);
  await page.waitForFunction((was) => document.querySelector('.grant-left').textContent !== was, left);
  steps++;

  // Websites: the PIN runs out before the eyes, an address says what is wrong with it, and what is
  // typed stays while the window hears news.
  await show(page, all['websites, the PIN']);
  const works = await text('[data-site-ends-at]');
  expect(/^Works for 9:\d\d, on this website only\.$/.test(works), where, look, `the PIN of a website says "${works}"`);
  await page.waitForFunction((was) => document.querySelector('[data-site-ends-at]').textContent !== was, works);
  steps++;
  expect(await page.getByRole('group', { name: 'PIN 739 204' }).isVisible(), where, look, 'the PIN of a website is not named for screen readers');
  await show(page, all['websites, none yet']);
  expect((await page.getByText('Ask here first').count()) === 0, where, look, 'keys can ask first with no website to ask for');
  const field = page.getByLabel('Address of the website');
  await field.fill('work.example.com');
  await page.evaluate(() => (window.__wrong = 'Type the whole address, with https:// in front.'));
  await field.press('Enter');
  await page.getByRole('alert').getByText('Type the whole address').waitFor();
  expect((await field.inputValue()) === 'work.example.com' && (await field.getAttribute('aria-invalid')) === 'true', where, look, 'a wrong address is lost or not marked');
  await field.fill('https://work.exam');
  await page.evaluate((value) => window.__push(value), all['websites, none yet']);
  await page.keyboard.type('ple.com');
  expect((await field.inputValue()) === 'https://work.example.com', where, look, `typing while a new state arrives gives "${await field.inputValue()}"`);
  await page.keyboard.press('Home');
  await page.evaluate((value) => window.__push(value), all['websites, none yet']);
  expect((await field.evaluate((e) => e.selectionStart)) === 0, where, look, 'the caret jumps when a new state arrives');
  await page.evaluate(() => (window.__wrong = null));
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('site-address').value === '');
  expect(JSON.stringify(await page.evaluate(() => window.__calls)) === JSON.stringify([['addWebsite', 'work.example.com'], ['addWebsite', 'https://work.example.com']]) && (await text('#site-problem')) === '', where, look, 'an address is not handed over, or its old problem stays');
  await show(page, all['websites, ask here first']);
  expect(await page.getByRole('switch', { name: 'Ask here first: Deploy' }).isDisabled(), where, look, 'a mark set on the phone can be taken away here');

  // Files: how far each is, and where dropped ones go.
  await show(page, all['files, every state']);
  const bar = page.getByRole('progressbar', { name: 'build-arm64.apk: 42%' });
  expect((await bar.evaluate((e) => e.getBoundingClientRect().height)) <= 3, where, look, 'the line of a file under way is thick');
  expect((await page.locator('#view').textContent()).match(/42%, 12(\.0)? MB\/s, \d/), where, look, 'a file under way does not say how fast it goes');
  const drag = (type) =>
    page.evaluate((name) => {
      const data = new DataTransfer();
      data.items.add(new File(['made up'], 'notes.txt'));
      document.body.dispatchEvent(new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer: data }));
    }, type);
  for (const [name, hint] of [['files, every state', 'Drop to send to Pixel 8'], ['files, nobody to send to', 'No phone or tablet can receive files yet'], ['files are off', 'File transfer is off']]) {
    await show(page, all[name]);
    await drag('dragenter');
    expect((await text('#drop-text')) === hint && (await page.locator('#drop').isVisible()), name, look, `dragging files over the window says "${await text('#drop-text')}"`);
    await drag('dragleave');
    expect(!(await page.locator('#drop').isVisible()), name, look, 'the place to drop files stays when they are gone');
  }
  await show(page, all['files, every state']);
  await drag('dragenter');
  await drag('drop');
  expect(JSON.stringify(await calls()) === '["sendDroppedFiles"]' && !(await page.locator('#drop').isVisible()), where, look, 'dropped files are not sent');
  await show(page, all['files, nobody to send to']);
  expect(await page.getByRole('button', { name: 'Send files…' }).isDisabled(), where, look, 'files can be sent to nobody');

  // The right mouse button names what it was pressed on; AuthDeck Agent opens the menu (windowMenu.ts).
  await show(page, all['files, every state']);
  const menuOf = async (what, open) => {
    await page.evaluate(() => (window.__calls.length = 0));
    await open();
    const [call, ...more] = await page.evaluate(() => window.__calls);
    expect(call?.[0] === 'openMenu' && more.length === 0 && call[2]?.x > 0 && call[2]?.y > 0, where, look, `${what}: the right mouse button asked for ${JSON.stringify([call, ...more])}`);
    return JSON.stringify(call?.[1]);
  };
  const rows = await page.evaluate(() => ({ devices: [...document.querySelectorAll('[data-device]')].map((e) => e.dataset.device), files: [...document.querySelectorAll('[data-file]')].map((e) => e.dataset.file) }));
  const state = all['files, every state'];
  expect(JSON.stringify(rows.devices) === JSON.stringify(state.devices.map((d) => d.deviceId)) && rows.files.length === state.transfers.length, where, look, `the rows are ${JSON.stringify(rows)}`);
  for (const id of rows.devices) expect((await menuOf(id, () => page.locator(`[data-device="${id}"]`).click({ button: 'right' }))) === JSON.stringify({ deviceId: id }), where, look, `the row of ${id} opens another menu`);
  for (const id of rows.files) expect((await menuOf(id, () => page.locator(`[data-file="${id}"]`).click({ button: 'right' }))) === JSON.stringify({ rowId: id }), where, look, `the row of ${id} opens another menu`);
  expect((await menuOf('the header', () => page.locator('#status-text').click({ button: 'right' }))) === '{}', where, look, 'the header opens the menu of a row');
  await show(page, all['websites, one browser']);
  expect((await menuOf('a website', () => page.locator('[data-site]').first().click({ button: 'right', position: { x: 120, y: 20 } }))) === JSON.stringify({ site: 'https://work.example.com' }), where, look, 'the row of a website opens another menu');
  // The field for an address keeps the menu of a text field, which AuthDeck Agent opens itself.
  await page.evaluate(() => (window.__calls.length = 0));
  expect(await page.evaluate(() => document.getElementById('site-address').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))), where, look, 'the field for an address has no menu to paste with');
  expect((await calls()).length === 0, where, look, 'the field for an address opens two menus');
  await show(page, all['files, every state']);
  await page.locator(`[data-focus-key="unpair-${rows.devices[0]}"]`).focus();
  expect((await menuOf('the keyboard', () => page.keyboard.press('Shift+F10'))) === JSON.stringify({ deviceId: rows.devices[0] }), where, look, 'the keyboard opens no menu of the row it is on');

  // The keyboard: a ring on what has the focus, and the focus stays when a new state arrives.
  await show(page, all['paired, activity']);
  await page.keyboard.press('Tab');
  const focus = () => page.evaluate(() => ({ key: document.activeElement?.dataset.focusKey ?? document.activeElement?.id, ring: getComputedStyle(document.activeElement).outlineStyle }));
  const first = await focus();
  expect(!!first.key && first.ring === 'solid', where, look, `Tab shows no ring: ${JSON.stringify(first)}`);
  await page.evaluate((value) => window.__push(value), all['paired, activity']);
  expect((await focus()).key === first.key, where, look, 'the focus is lost when a new state arrives');
  await page.keyboard.press('Enter');
  expect((await calls()).length === 1, where, look, 'Enter does not press the focused button');

  // A new state leaves a scrolled list where it was.
  const scrolled = await page.evaluate((value) => {
    const list = document.querySelector('.activity ol');
    list.scrollTop = 120;
    const was = list.scrollTop;
    window.__push(value);
    return { was, now: document.querySelector('.activity ol').scrollTop };
  }, all['paired, activity']);
  expect(scrolled.was > 0 && scrolled.now === scrolled.was, where, look, `the activity list jumps: ${JSON.stringify(scrolled)}`);

  // Files on their way bring new states all the time: a button that is held down still does its work.
  await show(page, all['files, every state']);
  const cancel = page.locator('[data-focus-key="cancel-t20"]');
  const again = () => page.evaluate((value) => window.__push(value), all['files, every state']);
  const at = await cancel.boundingBox();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await again();
  await page.mouse.up();
  expect(JSON.stringify(await calls()) === '["cancelTransfer"]', where, look, `a click while a new state arrives asks for ${JSON.stringify(await calls())}`);
  await page.evaluate(() => (window.__calls.length = 0));
  await cancel.focus();
  await page.keyboard.down(' ');
  await again();
  await page.keyboard.up(' ');
  expect(JSON.stringify(await calls()) === '["cancelTransfer"]', where, look, `the space bar while a new state arrives asks for ${JSON.stringify(await calls())}`);
  await page.mouse.down();
  await page.evaluate((value) => window.__push(value), all['paired, nothing run yet']);
  await page.mouse.up();
  await page.getByText('Nothing yet. Press a key').waitFor();

  // The key words as the app shows them: two lines of three with a wide space.
  await show(page, all.pairing);
  const keyWords = await page.locator('.key-words strong').evaluateAll((all) => all.map((e) => ({ text: e.textContent, width: e.getBoundingClientRect().width, lines: e.getClientRects().length })));
  expect(JSON.stringify(keyWords.map((k) => k.text)) === JSON.stringify([KEY_WORDS.slice(0, 3).join('   '), KEY_WORDS.slice(3).join('   ')]), where, look, `the key words read ${JSON.stringify(keyWords)}`);

  const violations = await page.evaluate(() => window.__violations);
  expect(violations.length === 0, where, look, `the content security policy stopped: ${violations.join(', ')}`);
}

async function main() {
  const folder = build();
  const server = await serve(folder);
  const { chromium } = createRequire(import.meta.url)(findPlaywright());
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const all = states(Date.now());
    if (pictures) {
      const { context, page } = await open(browser, SIZES[1], 'light', true);
      const calm = { ...all['paired, activity'], devices: all['paired, activity'].devices.slice(0, 2), activity: all['paired, activity'].activity.slice(1, 6), transfers: all['files, every state'].transfers.slice(0, 1) };
      for (const [name, state] of [['desktop-main', calm], ['desktop-pair', all.pairing]]) {
        await show(page, state);
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(pictures, `${name}.png`) });
      }
      await context.close();
      return;
    }
    // The licences over what was on the window when they were asked for.
    const wanted = Object.entries({ ...all, [LICENCES]: all['paired, activity'] }).filter(([name]) => !only || name.includes(only));
    if (wanted.length === 0) throw new Error(`No state has "${only}" in its name`);
    for (const size of SIZES) {
      for (const scheme of SCHEMES) {
        // The audit adds a style of its own, which the window's content security policy would stop.
        const { context, page, look } = await open(browser, size, scheme, true);
        const before = problems.size;
        for (const [name, state] of wanted) await lookAt(page, name, look, state);
        console.log(`${problems.size === before ? 'ok ' : 'BAD'} ${look}: ${wanted.length} states`);
        await context.close();
      }
    }
    if (!only) {
      // With the policy in force, as in the app.
      for (const scheme of SCHEMES) {
        const { context, page, look } = await open(browser, SIZES[1], scheme, false);
        const before = problems.size;
        const pressed = await pressAll(page, look, all);
        // Made afresh: on a busy computer the looks before took minutes, and the times in it run on.
        await behaviour(page, look, states(Date.now()));
        await licencesBehaviour(page, look, states(Date.now()));
        const kinds = ['copy', 'new-pin', 'pair-another', 'start-at-sign-in', 'runner', 'cli-path', 'open-settings', 'retry', 'end-all-grants', 'back', 'end-grant', 'unpair', 'open-deck', 'reset-deck', 'send-files', 'settings', 'cancel', 'show', 'websites', 'site-add', 'site-allow', 'site-pin', 'site-remove', 'browser-remove', 'folder-add', 'folder-remove', 'folder-editor', 'ask', 'licences'];
        const never = kinds.filter((kind) => !pressed.has(kind));
        expect(never.length === 0, 'the window', look, `no state has the button ${never.join(', ')}`);
        console.log(`${problems.size === before ? 'ok ' : 'BAD'} ${look}: every button and what moves`);
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
  for (const [line, where] of problems) console.log(`- ${line}\n    ${[...where].join('; ')}`);
  console.log(`${looks} looks at the window, ${steps} checks, ${problems.size} problems`);
  process.exitCode = problems.size === 0 ? 0 : 1;
}

await main();

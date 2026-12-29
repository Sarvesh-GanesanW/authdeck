// Opens the browser version of the app and goes through its screens like a person would, on phones
// and tablets, in both directions, in all colour schemes. It clicks, types and reads, and on every
// screen it looks for: words cut off or outside the screen, things lying on each other, words and
// signs too pale for what they lie on, things too small to press, and errors.
//
//   node tools/try-look.mjs                     everything (builds the app first)
//   node tools/try-look.mjs --web <folder>      with an export that is there already (--files <folder>: the
//                                               one with made-up file transfers)
//   node tools/try-look.mjs --only deck,edit    some parts (the names in PARTS below, computer,
//                                               and those in look-window.mjs and look-files.mjs)
//   node tools/try-look.mjs --on phone          one device (see DEVICES)
//
// Nothing leaves this computer: every request to another address is stopped and counts as a
// mistake. The part "computer" starts the agent of this repository in its dry-run mode, which writes
// down what a key would do and presses nothing, with a home folder of its own, and only on 127.0.0.1.
// Beside that there are the window of the computer deck (look-window.mjs), with AuthDeck Agent's side
// made up or, in "window computer", with that agent, and file transfer (look-files.mjs).
//
//   node tools/try-look.mjs --pictures docs/screenshots
//
// looks at nothing and takes the pictures of the deck that the README shows, with that dry agent.
//
// Otherwise it takes no pictures. It needs an installed Chrome and playwright-core (PLAYWRIGHT_CORE names its
// folder; without it a copy in one of the projects beside this one is used).
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { audit, auditWindowBar } from './look-audit.mjs';
import { fakeDeck } from './look-deck.mjs';
import { filesParts } from './look-files.mjs';
import { windowParts } from './look-window.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(root, 'app');
const agentDir = path.join(root, 'agent');
const option = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const only = option('only')?.split(',');
const onDevice = option('on')?.split(',');

/** Three ports in a row, from LOOK_PORT when another working copy checks its looks at the same time. */
const WEB_PORT = Number(process.env.LOOK_PORT ?? 8761);
const AGENT_PORT = WEB_PORT + 1;
const FILES_PORT = WEB_PORT + 2;
const PATIENCE = 20_000;
/** Parts tried at the same time. */
const SIDE_BY_SIDE = 3;

const DEVICES = {
  phone: { width: 390, height: 844, touch: true },
  'phone on its side': { width: 844, height: 390, touch: true },
  'small phone': { width: 360, height: 640, touch: true },
  tablet: { width: 820, height: 1180, touch: true },
  'tablet on its side': { width: 1280, height: 800, touch: true },
  'small tablet': { width: 600, height: 960, touch: true },
  'square tablet on its side': { width: 1024, height: 768, touch: true },
};
/** The window of the computer deck: a mouse and a keyboard, from as narrow as it goes to a full screen. */
const WINDOWS = {
  'narrow window': { width: 360, height: 640 },
  'small window': { width: 640, height: 480 },
  window: { width: 1024, height: 720 },
  'large window': { width: 1440, height: 900 },
  'full screen': { width: 2560, height: 1440 },
};
const WINDOW_LOOKS = [
  ['narrow window', 'paper'],
  ['small window', 'graphite'],
  ['window', 'paper'],
  ['window', 'graphite'],
  ['window', 'tide'],
  ['large window', 'tide'],
  ['full screen', 'paper'],
  ['full screen', 'graphite'],
];
const sizeOf = (device) => DEVICES[device] ?? WINDOWS[device];
/** Every device once in each of the two main schemes, and Tide on one of each kind. */
const LOOKS = [
  ['phone', 'paper'],
  ['phone', 'graphite'],
  ['phone on its side', 'paper'],
  ['phone on its side', 'graphite'],
  ['small phone', 'paper'],
  ['small phone', 'tide'],
  ['tablet', 'paper'],
  ['tablet', 'graphite'],
  ['tablet on its side', 'paper'],
  ['tablet on its side', 'graphite'],
  ['tablet on its side', 'tide'],
  ['small tablet', 'paper'],
  ['square tablet on its side', 'graphite'],
];

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-look-'));
const problems = [];
let checked = 0;
let steps = 0;

// The app, built and served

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

function exportWeb(out, more = [], env = {}) {
  const done = spawnSync('npx', ['expo', 'export', '-p', 'web', '--output-dir', out, ...more], { cwd: appDir, env: { ...process.env, ...env }, shell: process.platform === 'win32', encoding: 'utf8' });
  if (done.status !== 0) throw new Error(`The app did not build:\n${done.stdout}\n${done.stderr}`);
  return out;
}

function buildWeb() {
  const given = option('web');
  if (given) return path.resolve(given);
  console.log('Building the browser version of the app');
  return exportWeb(path.join(work, 'web'));
}

/** The app with made-up file transfers in it (app/src/transfer/shots.ts), a debug build. */
function buildFiles() {
  const given = option('files');
  if (given) return path.resolve(given);
  console.log('Building the app with made-up file transfers');
  return exportWeb(path.join(work, 'files'), ['--dev', '--clear'], { EXPO_PUBLIC_AUTHDECK_TRANSFER_SHOTS: '1' });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.ttf': 'font/ttf', '.png': 'image/png', '.ico': 'image/x-icon', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' };

/** What a computer answers before pairing; nothing behind it answers a PIN. */
const HELLO = {
  app: 'authdeck-agent',
  agentId: 'made-up-computer',
  name: 'Workbench',
  platform: 'linux',
  version: '0.7.0',
  protocol: Number(/PROTOCOL_VERSION = (\d+)/.exec(fs.readFileSync(path.join(appDir, 'src/protocol.ts'), 'utf8'))?.[1] ?? 2),
  port: WEB_PORT,
};

function serve(folder, port = WEB_PORT) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.endsWith('/hello')) {
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify(HELLO));
      return;
    }
    // A page of this address without the app in it: there what is saved can be changed in peace.
    if (url.pathname === '/blank.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('blank');
      return;
    }
    const wanted = path.join(folder, decodeURIComponent(url.pathname));
    const file = wanted.startsWith(folder) && fs.existsSync(wanted) && fs.statSync(wanted).isFile() ? wanted : path.join(folder, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

// What is saved on the device when it opens: a made-up computer that is switched off, and its deck

let keyCount = 0;
const key = (label, glyph, color, action = { type: 'command', command: 'echo', mode: 'background' }) => ({
  id: `k${++keyCount}`,
  label,
  icon: glyph ? { kind: 'glyph', name: glyph } : { kind: 'none' },
  color,
  action,
});
const codeKey = (label, accountId, glyph = 'shield') => ({ ...key(label, glyph, 'alpha', null), otp: { accountId } });

function savedState(colorway, { computers = 1, linked = true, decks = true } = {}) {
  keyCount = 0;
  const computer = (agentId, name, platform) => ({
    agentId,
    name,
    platform,
    hosts: ['127.0.0.1'],
    port: 9,
    ...(linked ? { linkKey: Buffer.from(randomBytes(32)).toString('base64url') } : {}),
    pairedAt: 1_760_000_000_000,
  });
  const shortcut = { type: 'hotkey', modifiers: ['mod', 'shift'], key: 'p' };
  const pages = [
    {
      id: 'p1',
      name: 'Code',
      focusApp: { appId: 'editor', appName: 'Editor' },
      slots: [
        key('Command palette', 'square-chevron-right', 'alpha', shortcut),
        key('Find in files', 'files', 'mod', shortcut),
        key('Start debugging', 'play', 'b', { type: 'hotkey', modifiers: [], key: 'f5' }),
        key('Stop', 'circle-stop', 'a', shortcut),
        key('Status', 'git-branch', 'c'),
        // Names of the two sets of signs older versions had.
        key('Close editor', 'close', 'mod', shortcut),
        key('Rename symbol', 'FileCode', 'alpha', shortcut),
        key('Internationalisation', null, 'alpha', { type: 'text', text: 'hello', pressEnter: false }),
        null,
        key('Open localhost', 'globe', 'alpha', { type: 'url', url: 'http://localhost:3000' }),
        null,
        key('', 'rocket', 'c'),
      ],
    },
    { id: 'p2', name: 'Git', focusApp: null, slots: [key('Pull', 'download', 'c'), key('Push', 'upload', 'c'), key('Recent commits', 'clock', 'alpha'), null, null, null] },
    { id: 'p3', name: 'Empty', focusApp: null, slots: Array(12).fill(null) },
    {
      id: 'p4',
      name: '2FA',
      focusApp: null,
      otp: true,
      autoAccounts: [],
      slots: [codeKey('GitHub', 'a1', 'git-branch'), codeKey('AWS', 'a2', 'cloud'), codeKey('Steam', 'a8', 'gamepad'), codeKey('Sentry', 'a7', 'users'), null, null],
    },
  ];
  const all = [computer('workbench', 'Workbench', 'linux'), computer('studio', 'Studio machine with a long name', 'macos')].slice(0, computers);
  return {
    state: {
      deviceId: 'device-under-test',
      computers: all,
      activeId: all[0]?.agentId ?? null,
      decks: decks ? Object.fromEntries(all.map((c) => [c.agentId, { pages, twoFaOffered: true }])) : {},
      pageIndex: {},
      settings: { colorway, haptics: false, keySounds: false, keepAwake: false, autoSwitch: true, sublegends: true },
    },
    version: 4,
  };
}

// One open app: a page of the browser with short words for what a person does on it

class Tour {
  constructor(page, device, scheme) {
    this.page = page;
    this.device = device;
    this.scheme = scheme;
    this.where = '';
    this.count = 0;
    /** How long the answers of the computer are held back, in ms. */
    this.holdAnswers = 0;
  }

  get compact() {
    const { width, height } = sizeOf(this.device);
    return (this.inWindow ? width : Math.min(width, height)) < 600;
  }

  /** The key editor opens as a sheet, not beside the deck. */
  get editsInSheet() {
    return this.compact || sizeOf(this.device).width < 900;
  }

  /** The app is the computer deck, not a phone or a tablet. */
  get inWindow() {
    return this.device in WINDOWS;
  }

  /** Beside the deck there is room for a pane, as useScreen().wide says. */
  get wide() {
    return !this.compact && DEVICES[this.device].width >= 900;
  }

  problem(text) {
    this.count++;
    problems.push({ look: `${this.device}, ${this.scheme}`, where: this.where, text });
  }

  /**
   * Opens the app afresh with what is saved on the device; `marks` are the notes a last launch left
   * beside it, `deck` what AuthDeck Agent's side of a window is like (look-deck.mjs).
   */
  async open(saved, query = '', marks = {}, deck = {}) {
    await this.page.goto(`http://127.0.0.1:${WEB_PORT}/blank.txt`).catch(() => undefined);
    await this.page.evaluate(
      ([value, beside, agentSide]) => {
        localStorage.clear();
        if (agentSide) sessionStorage.setItem('look-deck', agentSide);
        if (value !== null) localStorage.setItem('authdeck-v1', value);
        for (const [name, note] of Object.entries(beside)) localStorage.setItem(name, note);
      },
      [saved === null ? null : typeof saved === 'string' ? saved : JSON.stringify(saved), marks, this.inWindow ? JSON.stringify({ platform: this.scheme === 'graphite' ? 'macos' : 'windows', ...deck }) : null],
    );
    await this.page.goto(`http://127.0.0.1:${WEB_PORT}/${query}`);
    await this.page.waitForFunction(() => document.querySelector('#root')?.textContent, null, { timeout: PATIENCE });
  }

  /** The one of `found` a person sees: not on a page of keys beside this one, not under a sheet. */
  inSight(found) {
    return found.filter({ visible: true }).and(this.page.locator(':not([inert] *)')).last();
  }

  /** Opens the build with the made-up file transfers. */
  async openFiles(query) {
    // From a page without the app: while it runs, it could write its state again after the clearing.
    await this.page.goto(`http://127.0.0.1:${FILES_PORT}/blank.txt`);
    await this.page.evaluate(() => localStorage.clear());
    await this.page.goto(`http://127.0.0.1:${FILES_PORT}/${query}`);
    await this.page.waitForFunction(() => document.querySelector('#root')?.textContent, null, { timeout: PATIENCE });
  }

  get width() {
    return sizeOf(this.device).width;
  }

  button(name, exact = true) {
    return this.inSight(this.page.getByRole('button', { name, exact }));
  }

  async press(name, role = 'button', exact = true) {
    steps++;
    const target = this.inSight(this.page.getByRole(role, { name, exact }));
    await target.click({ timeout: PATIENCE });
  }

  async write(label, text) {
    steps++;
    // "Word 1" is also the start of "Word 12".
    const exact = typeof label === 'string' && /^Word \d/.test(label);
    await this.page.getByRole('textbox', { name: label, exact }).filter({ visible: true }).last().fill(text, { timeout: PATIENCE });
  }

  /** Waits for words on the screen. */
  async reads(text) {
    steps++;
    await this.page.getByText(text).filter({ visible: true }).first().waitFor({ timeout: PATIENCE });
  }

  async gone(text) {
    steps++;
    await this.page.getByText(text).filter({ visible: true }).first().waitFor({ state: 'hidden', timeout: PATIENCE });
  }

  expect(condition, text) {
    steps++;
    if (!condition) this.problem(text);
  }

  /** Opens the app with a sample vault in the state `query` names, and goes to the vault. */
  async openVault(query = '') {
    await this.open(savedState(this.scheme), query);
    await this.press('Settings');
    await this.press('Open vault');
  }

  async closeSheet() {
    await this.press('Close');
    await this.settle();
  }

  /** Until nothing moves any more. */
  async settle() {
    let last = '';
    for (let same = 0, turn = 0; same < 2 && turn < 40; turn++) {
      await this.page.waitForTimeout(90);
      const now = await this.page.evaluate(() =>
        [...document.querySelectorAll('#root *, body > div *')]
          .slice(0, 3000)
          .map((e) => {
            const r = e.getBoundingClientRect();
            // Something still fading keeps its place but not its colour. The app's own fades are written to the element.
            return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${e.style.opacity}`;
          })
          .concat(document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity).length)
          .join(';'),
      );
      same = now === last && now.endsWith(';0') ? same + 1 : 0;
      last = now;
    }
  }

  /** The row of pages starts at the edge of a page, and the current page is all in sight. */
  async rowOfPages(name) {
    this.where = name;
    await this.settle();
    const found = await this.page.evaluate(() => {
      const list = [...document.querySelectorAll('[role="tablist"]')].find((e) => e.checkVisibility());
      const from = list.getBoundingClientRect();
      const tabs = [...list.querySelectorAll('[role="tab"]')].map((e) => ({ name: e.textContent, current: e.getAttribute('aria-selected') === 'true', left: e.getBoundingClientRect().left - from.left, right: e.getBoundingClientRect().right - from.right }));
      // The tinted plate behind the current page: what comes before the pages in the row they stand in, two ends and a middle.
      const parts = [];
      for (let e = list.querySelector('[role="tab"]').parentElement.firstElementChild; e && e.getAttribute('role') !== 'tab'; e = e.nextElementSibling) parts.push(e.getBoundingClientRect());
      const plate = { left: Math.min(...parts.map((r) => r.left)), right: Math.max(...parts.map((r) => r.right)) };
      const on = list.querySelector('[role="tab"][aria-selected="true"]').getBoundingClientRect();
      const plateOff = Math.max(Math.abs(plate.left - on.left), Math.abs(plate.right - on.right));
      return { cut: tabs.filter((tab) => tab.left < -2 && tab.left + from.left + 2 < from.left && tab.right + from.right > from.left + 2), current: tabs.find((tab) => tab.current), plate: plateOff };
    });
    this.expect(found.cut.length === 0, `the row of pages starts inside ${JSON.stringify(found.cut)}`);
    this.expect(found.plate < 2, `the plate of the current page is off by ${Math.round(found.plate)}`);
    this.expect(found.current && found.current.left > -2 && found.current.right < 2, `the current page is not all in sight: ${JSON.stringify(found.current)}`);
  }

  /** Looks at the screen as it is, then further down where it scrolls. `cut`: words that may end in an ellipsis. */
  async look(name, { cut = [] } = {}) {
    this.where = name;
    await this.settle();
    const found = new Set();
    for (let part = 0; part < 14; part++) {
      const { problems: seen, more } = await this.page.evaluate(audit, { first: part === 0, cut: cut.map(String), press: this.inWindow ? 32 : 44 });
      for (const text of seen) found.add(text);
      if (this.inWindow) for (const text of await this.page.evaluate(auditWindowBar)) found.add(text);
      checked++;
      if (!more) break;
      await this.page.waitForTimeout(120);
    }
    await this.page.evaluate(audit, { back: true });
    for (const text of found) this.problem(text);
  }
}

// The parts

const PARTS = {
  /** A page with one mistake of each kind: a look that finds nothing on a broken page is worth nothing. */
  async audit(t) {
    await t.page.goto('about:blank');
    await t.page.setContent(`<style>*{box-sizing:border-box}body{margin:0;font:16px Geist;color:#000;background:#fff}div,button,span{position:absolute}</style>
      <div style="left:10px;top:10px">good words</div>
      <div style="left:10px;top:40px;width:60px;overflow:hidden;white-space:nowrap">words that are too long</div>
      <div style="left:10px;top:70px;width:60px;height:22px;overflow:hidden"><span style="white-space:nowrap">words in a small box</span></div>
      <div style="left:${DEVICES[t.device].width - 40}px;top:100px;white-space:nowrap">words outside</div>
      <div style="left:10px;top:130px;color:#aaa">pale words</div>
      <div style="left:10px;top:160px">words below</div><div style="left:14px;top:164px">words above</div>
      <div style="left:10px;top:190px;font-family:serif">foreign words</div>
      <div style="left:300px;top:200px"><svg width="60" height="40"><circle cx="20" cy="20" r="30" stroke="#000"/></svg></div>
      <button style="left:10px;top:220px;width:30px;height:20px">x</button>
      <button style="left:10px;top:250px;width:80px;height:44px">one</button><button style="left:60px;top:260px;width:80px;height:44px">two</button>
      <button style="left:200px;top:10px;width:44px;height:44px;background:#fff" aria-label="sign"><svg width="20" height="20"><path d="M2 2h9" stroke="#ddd"/></svg></button>`);
    const { problems: found } = await t.page.evaluate(audit, { first: true });
    for (const wanted of [
      'cut off: "words that are too long"', 'runs out of what it lies in: "words in a small box"', 'outside of the screen: "words outside"', 'too pale, 2.3 to 1: "pale words"',
      'lies on other words: "words below" and "words above"', 'not in Geist (serif): "foreign words"', 'narrow to press, 30 wide: "x"', 'low to press, 20 high: "x"',
      'lies on another button: "one" and "two"', 'sign too pale, 1.4 to 1: in "sign"',
    ]) t.expect(found.includes(wanted), `the look did not find ${wanted}`);
    t.expect(found.some((text) => /^a drawing 60 wide is cut off/.test(text)), 'the look did not find the drawing that is cut off');
    t.expect(!found.some((text) => text.includes('good words')), 'the look finds a mistake where there is none');
  },

  async pairing(t) {
    await t.open(null);
    await t.reads('Pair with the computer you code on');
    await t.look('Pairing');
    await t.press('Enter address');
    await t.look('Pairing, address');
    const address = t.page.getByRole('textbox').filter({ visible: true }).last();
    await address.fill('example.test');
    await t.press('Find computer').catch(async () => t.press(/Check|Continue|Next|Find|Connect/));
    await t.look('Pairing, wrong address');
    await address.fill(`127.0.0.1:${WEB_PORT}`);
    await t.press(/Check|Continue|Next|Find|Connect/);
    await t.reads(/Type the PIN shown on Workbench/);
    await t.look('PIN');
    for (const digit of '1234') await t.press(digit);
    await t.page.getByLabel('PIN for Workbench: 4 of 6 digits typed').waitFor({ timeout: PATIENCE });
    await t.press('Delete last digit');
    await t.page.getByLabel('PIN for Workbench: 3 of 6 digits typed').waitFor({ timeout: PATIENCE });
    await t.look('PIN, three digits');
    for (const digit of '456') await t.press(digit);
    await t.gone(/^Pairing with/);
    await t.look('PIN, no answer');
  },

  async deck(t) {
    await t.open(savedState(t.scheme, { computers: 2 }));
    await t.reads('Command palette').catch(() => undefined);
    for (const name of ['Find in files', 'Stop', 'Close editor']) await t.button(new RegExp(`^${name}`), false).waitFor({ timeout: PATIENCE });
    await t.look('Deck', { cut: [/Internationalisation/, /…$/] });
    const tab = (name) => t.page.getByRole('tab', { name: new RegExp(`^${name}`) });
    await tab('Git').click();
    await t.button(/^Pull/, false).waitFor({ timeout: PATIENCE });
    await t.look('Deck, a page with few keys');
    await tab('Empty').click();
    await t.reads('No keys on this page');
    await t.look('Deck, empty page');
    await tab('2FA').click();
    await t.look('Deck, codes', { cut: [/…$/] });
    await t.rowOfPages('The row of pages at 2FA');
    await tab('Code').click();
    await t.rowOfPages('The row of pages at its start');
    await t.settle();

    // The menu of a key.
    await t.button(/^Stop/, false).click({ delay: 900 });
    await t.page.getByRole('menuitem', { name: 'Duplicate' }).waitFor({ timeout: PATIENCE });
    await t.look('Menu of a key', { cut: [/…$/] });
    await t.press('Move to page', 'menuitem');
    await t.look('Move a key');
    await t.press('Move to Git');
    await t.reads('Moved to Git');
    await t.look('Message', { cut: [/…$/] });

    // The computers.
    await t.page.getByRole('button', { name: /^Workbench/ }).filter({ visible: true }).last().click();
    await t.reads('Studio machine with a long name');
    await t.look('Computers');
    await t.press('Forget Studio machine with a long name');
    await t.look('Forget a computer?');
    await t.press('Cancel');
    await t.settle();
    await t.closeSheet();

    // Settings.
    await t.press('Settings');
    await t.look('Settings');
    const before = await t.page.evaluate(() => JSON.parse(localStorage.getItem('authdeck-v1')).state.settings);
    await t.page.getByRole('switch').filter({ visible: true }).first().click();
    const other = t.scheme === 'paper' ? 'Ink' : 'Paper';
    await t.press(new RegExp(`^${other}\\.`), 'radio', false);
    await t.settle();
    const after = await t.page.evaluate(() => JSON.parse(localStorage.getItem('authdeck-v1')).state.settings);
    t.expect(after.colorway === (other === 'Ink' ? 'graphite' : 'paper'), `choosing ${other} saved "${after.colorway}"`);
    t.expect(JSON.stringify({ ...before, colorway: 0 }) !== JSON.stringify({ ...after, colorway: 0 }), 'a switch in the settings changed nothing');
    await t.look(`Settings after changing to ${other}`);
  },

  async repair(t) {
    await t.open(savedState(t.scheme, { linked: false }));
    await t.reads('Workbench needs pairing again');
    await t.look('A computer to pair again', { cut: [/Internationalisation/] });
    await t.press('Pair again');
    await t.reads(/Type the PIN shown on Workbench/);
    if (t.compact) {
      await t.look('Pairing again, PIN');
      await t.press('Back to computers');
    }
    await t.reads('Pair Workbench again');
    await t.look('Pairing again');
    // Beside the PIN there is a second Cancel, for the PIN alone.
    await t.page.getByRole('button', { name: 'Cancel', exact: true }).filter({ visible: true }).first().click();
    await t.reads('Workbench needs pairing again');
  },

  async edit(t) {
    await t.open(savedState(t.scheme));
    await t.press('Edit');
    await t.button('Done').waitFor({ timeout: PATIENCE });
    await t.look('Editing', { cut: [/Internationalisation/, /…$/] });

    await t.button(/^Stop/, false).click();
    await t.reads('When pressed');
    await t.look('A key', { cut: [/…$/] });
    await t.write('Label', 'Halt');
    await t.press(/^Blue/, 'radio', false);
    for (const kind of ['Open app', 'Press keys', 'Run command', 'Open link', 'Open file or folder', 'Type text', 'Sequence', '2FA code']) {
      await t.press(kind, 'radio');
      await t.look(`A key: ${kind}`, { cut: [/…$/] });
    }
    await t.press('Press keys', 'radio');
    await t.press(/Choose the key to press|^Key:/, 'button', false);
    await t.look('Choosing the key to press');
    await t.closeSheet();
    await t.press('Change symbol');
    await t.look('Signs');
    await t.page.getByRole('textbox').filter({ visible: true }).last().fill('rocket');
    await t.press('Rocket', 'button', false).catch(async () => t.press(/^rocket/i, 'radio', false));
    await t.settle();
    const saved = await t.page.evaluate(() => JSON.parse(localStorage.getItem('authdeck-v1')).state.decks.workbench.pages[0].slots[3]);
    t.expect(saved?.label === 'Halt' && saved?.color === 'c' && saved?.icon?.name === 'rocket', `the key was saved as ${JSON.stringify(saved)}`);
    await t.press('Delete key');
    await t.look('Delete a key?', { cut: [/…$/] });
    await t.press('Delete key');
    await t.settle();
    const emptied = await t.page.evaluate(() => JSON.parse(localStorage.getItem('authdeck-v1')).state.decks.workbench.pages[0].slots[3]);
    t.expect(emptied === null, 'the deleted key is still there');

    // A new key in an empty place, left blank: it goes away again.
    await t.press('Add a key in slot 4');
    await t.reads('When pressed');
    await t.look('A new key');
    await t.press(t.editsInSheet ? 'Close' : 'Done editing this key');
    await t.settle();

    // The settings of a page.
    await t.page.getByRole('tab', { name: /^Code/ }).click();
    await t.reads('Spots for keys');
    await t.look('A page');
    await t.press('More spots');
    await t.write('Name', 'Work');
    await t.closeSheet();
    const page = await t.page.evaluate(() => JSON.parse(localStorage.getItem('authdeck-v1')).state.decks.workbench.pages[0]);
    t.expect(page.name === 'Work' && page.slots.length === 13, `the page was saved as ${page.name} with ${page.slots.length} places`);
    await t.press('Add page');
    await t.reads('Spots for keys');
    await t.write('Name', 'A page with a long name');
    await t.closeSheet();
    await t.rowOfPages('The row of pages at a new page');
    t.expect((await t.page.getByRole('tab', { selected: true }).filter({ visible: true }).first().textContent()) === 'A page with a long name', 'the page that was added is not the one that is open');
    await t.press('Done');
    await t.button('Edit').waitFor({ timeout: PATIENCE });
  },

  async vault(t) {
    await t.open(savedState(t.scheme));
    await t.press('Settings');
    await t.press('Open vault');
    await t.reads('Accounts');
    await t.look('Vault', { cut: [/…$/, /@/, /studio/] });
    await t.write('Search accounts', 'git');
    await t.settle();
    const rows = (name) => t.page.getByRole('button', { name }).filter({ visible: true }).count();
    t.expect((await rows('GitHub, ada-lovelace')) === 1 && (await rows('Cloudflare, studio account')) === 0, 'searching "git" does not leave GitHub alone');
    await t.write('Search accounts', 'nothing like it');
    await t.look('Vault, nothing found');
    await t.write('Search accounts', '');
    await t.press('GitHub, ada-lovelace');
    await t.reads(/New code in/);
    await t.look('An account');
    await t.closeSheet();

    await t.press('Add account');
    await t.look('Add an account');
    await t.press('Type the key');
    await t.look('Add an account by its key');
    await t.press('Import');
    await t.look('Import accounts');
    await t.closeSheet();
    await t.page.getByRole('button', { name: /new phrase|recovery phrase/i }).filter({ visible: true }).last().click();
    await t.look('A new recovery phrase');
    await t.closeSheet().catch(() => t.press('Cancel'));

    await t.press('Lock now');
    await t.reads('Vault locked');
    await t.look('Vault, locked');
    await t.press('Unlock');
    await t.reads('Accounts');
  },

  async intro(t) {
    await t.open(savedState(t.scheme), '?vault=none');
    await t.page.getByRole('tab', { name: /^2FA/ }).click();
    await t.reads('2FA codes on your deck');
    await t.look('Codes before there is a vault');
    await t.press('Set up');
    await t.reads('Two-factor codes on your deck');
    await t.look('Setting up the vault');
    await t.press('Set up a new vault');
    await t.button("I've written them down").waitFor({ timeout: PATIENCE });
    await t.look('The recovery phrase');
    const words = await t.page.evaluate(() =>
      Object.fromEntries([...document.querySelectorAll('[aria-label^="Word "]')].map((e) => /^Word (\d+): (.+)$/.exec(e.getAttribute('aria-label'))).filter(Boolean).map((m) => [m[1], m[2]])),
    );
    t.expect(Object.keys(words).length === 12, `the phrase shows ${Object.keys(words).length} words`);
    await t.press("I've written them down");
    await t.settle();
    await t.look('Checking the phrase');
    const fields = await t.page.getByRole('textbox', { name: /^Word \d+$/ }).filter({ visible: true }).all();
    t.expect(fields.length > 0, 'the check asks for no word');
    for (const field of fields) {
      const n = /\d+/.exec(await field.getAttribute('aria-label'))[0];
      await field.fill(words[n]);
    }
    await t.press('Check words');
    await t.button('Done').waitFor({ timeout: PATIENCE });
    await t.look('The phrase is checked');
    await t.press('Done');
    await t.reads('No accounts yet');
    await t.look('Vault without accounts', { cut: [/…$/] });

    await t.open(savedState(t.scheme), '?vault=none');
    await t.page.getByRole('tab', { name: /^2FA/ }).click();
    await t.press('Set up');
    await t.press('Restore with recovery phrase');
    await t.look('Restoring with the phrase');
    await t.write('Word 1', 'gua');
    await t.look('Restoring, suggestions');
  },

  async env(t) {
    const openVault = async (query) => {
      await t.open(savedState(t.scheme), query);
      await t.press('Settings');
      await t.press('Open vault');
      await t.reads('Accounts');
    };
    await openVault('?env=full');
    await t.page.getByRole('button', { name: /acme-api/ }).filter({ visible: true }).first().click();
    await t.reads('DATABASE_URL');
    await t.look('An env set', { cut: [/…$/] });
    await t.press('Add');
    await t.look('Add a variable');
    await t.closeSheet();
    for (const kind of ['run', 'pull', 'push', 'create', 'join-keys', 'problem']) {
      await t.open(savedState(t.scheme), `?env=full&envRequest=${kind}`);
      await t.page.getByRole('button', { name: /Deny|Close|Cancel/ }).filter({ visible: true }).first().waitFor({ timeout: PATIENCE });
      await t.look(`A request of the computer: ${kind}`);
    }
    await t.open(savedState(t.scheme), '?env=full&envJoin=own');
    await t.look('Another device asks to join');
    await openVault('?env=empty');
    await t.look('Vault without env sets', { cut: [/…$/, /@/, /studio/] });
  },

  /** What the deck shows while something is not yet, or no longer, as it should be. */
  async notices(t) {
    await t.open(savedState(t.scheme, { decks: false }));
    await t.reads('Waiting for Workbench');
    await t.look('Waiting for the computer');

    await t.open(savedState(t.scheme), '', {
      'authdeck-connect-canary-v1': JSON.stringify({ v: 2, held: [['127.0.0.1', Date.now()]], strikes: [], connecting: [], sweeping: false }),
    });
    await t.reads(/closed while connecting/);
    await t.look('An address that is left alone', { cut: [/…$/, /Internationalisation/] });
    await t.press('Not now', 'link');
    await t.gone(/closed while connecting/);

    await t.open(savedState(t.scheme), '', { 'authdeck-icon-canary-v1': JSON.stringify(['workbench']) });
    await t.reads('Icons from Workbench are hidden');
    await t.look('Icons that are hidden', { cut: [/…$/, /Internationalisation/] });
  },

  /** The page of licences, from the row under the version number. The computer deck has none. */
  async licences(t) {
    await t.open(savedState(t.scheme));
    await t.press('Settings');
    if (t.inWindow) {
      await t.reads(/^Version /);
      t.expect((await t.button('Licences').count()) === 0, 'the computer deck has a row of licences of its own');
      return;
    }
    await t.press('Licences');
    await t.reads('What is included');
    await t.settle();
    t.expect((await t.page.getByRole('heading', { name: 'What is included' }).filter({ visible: true }).count()) === 1, 'the list of what is included has no heading');
    // The page is very long: its beginning stands for all of it.
    t.where = 'Licences';
    const { problems: seen } = await t.page.evaluate(audit, { first: true, cut: [], press: 44 });
    for (const text of seen) t.problem(text);
    await t.page.evaluate(audit, { back: true });
    checked++;
    await t.closeSheet();
    await t.reads(/^Version /);
  },

  async computers(t) {
    await t.open(savedState(t.scheme, { computers: 2 }));
    await t.press('Settings');
    await t.press('Manage');
    await t.reads('Studio machine with a long name');
    await t.look('Computers, from the settings');
    await t.press('Add a computer');
    await t.reads('Pair with the computer you code on').catch(() => t.reads(/Pair/));
    await t.look('Pairing another computer');
    await t.page.getByRole('button', { name: 'Cancel', exact: true }).filter({ visible: true }).first().click();
  },

  async account(t) {
    await t.openVault();
    await t.press('GitHub, ada-lovelace');
    await t.reads(/New code in/);
    await t.write('Name on the key', 'GitHub work');
    await t.look('An account with a new name', { cut: [/…$/] });
    await t.press('Delete account');
    await t.reads(/^Delete GitHub/);
    await t.look('Delete an account?', { cut: [/…$/] });
    await t.press('Cancel');
    await t.settle();
    await t.press('Save name');
    await t.settle();
    await t.look('After saving the name', { cut: [/…$/, /@/, /studio/] });
  },

  async adding(t) {
    await t.openVault();
    await t.press('Add account');
    await t.write('Link from the QR code', 'https://example.test');
    await t.press('Read the link');
    await t.reads(/isn't a 2FA setup code/);
    await t.look('A link that is no code');
    await t.write('Link from the QR code', 'otpauth://totp/GitHub:ada?secret=JBSWY3DPEHPK3PXP');
    await t.press('Read the link');
    await t.reads(/^Found GitHub/);
    await t.look('A code that was read');

    await t.press('Type the key');
    await t.write('Key', 'short');
    await t.press('Add account');
    await t.reads(/at least 16/);
    await t.look('A key that is too short');
    await t.press('Advanced');
    await t.look('Adding by key, advanced');
    await t.press('HOTP', 'radio');
    await t.look('Adding by key, a counter');

    await t.press('Import');
    await t.write('Link from the QR code', 'otpauth-migration://offline?data=made-up');
    await t.press('Read the link');
    await t.look('Import, one code of two', { cut: [/…$/, /@/] });
    await t.press(/^Review 2 accounts/, 'button', false);
    await t.look('Import, choosing what to add', { cut: [/…$/, /@/] });
    await t.press(/^Add 2 accounts/);
    await t.settle();
    await t.look('After importing', { cut: [/…$/, /@/, /studio/] });
  },

  async phrase(t) {
    const words = 'guard tank tongue pass mask doll joy bargain dragon hole slide depend'.split(' ');
    await t.openVault();
    await t.press('Make a new phrase');
    await t.reads('Make a new recovery phrase');
    await t.look('A new phrase: the old one first');
    await t.press("I don't have my phrase", 'link');
    await t.look('A new phrase: without the old one');
    await t.press('Back');
    for (const [i, word] of words.entries()) await t.write(`Word ${i + 1}`, word);
    await t.press('Make new phrase');
    await t.button("I've written them down").waitFor({ timeout: PATIENCE });
    await t.look('The new phrase');
    await t.press('Close');
    await t.reads('Stop without saving the phrase?');
    await t.look('Stop without saving the phrase?');
    await t.press('Stop');

    await t.open(savedState(t.scheme), '?vault=none');
    await t.page.getByRole('tab', { name: /^2FA/ }).click();
    await t.press('Set up');
    await t.press('Restore with recovery phrase');
    for (const [i, word] of words.entries()) await t.write(`Word ${i + 1}`, word);
    await t.look('Restoring, all words typed');
    await t.press('Restore vault');
    await t.reads('Your vault is back');
    await t.look('The vault is back');
  },

  async states(t) {
    await t.openVault('?vault=locked');
    await t.reads('Vault locked');
    await t.look('Vault, locked from the start');

    await t.openVault('?vault=troubles');
    await t.reads('Changes are missing here');
    await t.look('Vault with every warning', { cut: [/…$/, /@/, /studio/] });
    await t.press('Review them');
    await t.look('Changes that were caught', { cut: [/…$/] });

    await t.openVault('?vault=removed');
    await t.reads('This device was removed from the vault');
    await t.look('Vault, this device removed', { cut: [/…$/, /@/, /studio/] });
    await t.press('Delete from this device');
    await t.look('Delete the vault from this device?', { cut: [/…$/, /@/, /studio/] });
    await t.press('Cancel');

    await t.openVault('?vault=paused');
    await t.press('Add account');
    await t.reads('Adding accounts is paused');
    await t.look('Adding is paused');

    await t.openVault('?vault=quiet');
    await t.press('Add account');
    await t.reads('Add anyway?');
    await t.look('Add anyway?');
  },

  /** The screens of a vault with more than one device, which this release keeps switched off. */
  async devices(t) {
    await t.open(savedState(t.scheme), '?vault=devices');
    await t.reads(/Pixel 8/);
    await t.look('Another device wants to join');
    await t.press('Answer');
    await t.page.getByLabel('Check code 4 7 1, 2 9 0').filter({ visible: true }).first().waitFor({ timeout: PATIENCE });
    await t.look('Comparing the codes to approve');
    await t.press('Approve');
    await t.settle();
    await t.press('Settings');
    await t.press('Open vault');
    await t.reads('Trusted devices');
    await t.look('Vault with its devices', { cut: [/…$/, /@/, /studio/] });
    await t.press('Remove');
    await t.look('Remove a device?', { cut: [/…$/, /@/, /studio/] });
    await t.page.getByRole('button', { name: 'Remove', exact: true }).filter({ visible: true }).last().click();
    await t.reads('Reset 2FA on these sites');
    await t.look('Sites to reset');

    await t.open(savedState(t.scheme), '?vault=none,devices');
    await t.press('Deny');
    await t.page.getByRole('tab', { name: /^2FA/ }).click();
    await t.press('Set up');
    await t.press('Join a vault from another device');
    await t.reads('Join a vault');
    await t.look('Joining a vault');
    await t.press('Ask to join');
    await t.reads('Compare the codes');
    await t.look('Joining, comparing the codes');
  },

  /** Each kind of env set, and what can be done in it. */
  async sets(t) {
    const openSet = async (name, query = '?env=full') => {
      await t.openVault(query);
      await t.page.getByRole('button', { name: new RegExp(`^${name},`) }).filter({ visible: true }).first().click();
    };
    const quiet = { cut: [/…$/, /@/, /studio/] };

    await openSet('acme-api');
    await t.reads('DATABASE_URL');
    await t.press('Show DATABASE_URL', 'button', false).catch(() => t.press(/DATABASE_URL.*show|show.*DATABASE_URL|Reveal/i, 'button', false));
    await t.settle();
    await t.look('A set with a value shown', quiet);
    await t.page.getByRole('button', { name: /^DATABASE_URL, version/ }).filter({ visible: true }).first().click();
    await t.reads('Read by');
    await t.look('A variable', quiet);
    await t.press('Delete');
    await t.look('Delete a variable?', quiet);
    await t.press('Cancel');
    await t.settle();
    await t.closeSheet();
    await t.page.getByRole('button', { name: 'Add', exact: true }).filter({ visible: true }).last().click();
    await t.reads(/^Add to acme-api/);
    await t.look('Add a member: my device');
    await t.press('A teammate', 'radio');
    await t.look('Add a member: a teammate');
    await t.closeSheet();
    await t.page.getByRole('button', { name: 'Remove', exact: true }).filter({ visible: true }).first().click();
    await t.look('Remove a member?', quiet);
    await t.page.getByRole('button', { name: 'Remove', exact: true }).filter({ visible: true }).last().click();
    await t.reads('Rotate these at their providers');
    await t.look('What to rotate', quiet);
    await t.press('Done');

    await t.openVault('?env=full');
    await t.press('Review');
    await t.look('A teammate asks to join', quiet);

    await t.openVault('?env=full');
    await t.page.getByRole('button', { name: /key words|words match|Check/i }).filter({ visible: true }).first().click();
    await t.look('The words of the owner', quiet);

    await openSet('ledgerline');
    await t.reads(/Owner's phone lost/);
    await t.look('A set of someone else', quiet);
    await t.press('Become owner');
    await t.look('Become owner');

    await openSet('acme-web');
    await t.reads(/isn't one of its/);
    await t.look('A set this phone is not in', quiet);
    await t.press('Ask to join');
    await t.settle();
    await t.look('Asking to join a set', quiet);

    await openSet('tidepool-web');
    await t.reads('You were removed');
    await t.look('A set this phone was removed from', quiet);
    await t.press('Delete from this phone');
    await t.look('Delete a set from this phone?', quiet);
  },

  async trouble(t) {
    const quiet = { cut: [/…$/, /@/, /studio/] };
    await t.openVault('?env=errors');
    await t.look('Env sets with problems', quiet);
    await t.page.getByRole('button', { name: /^acme-api,/ }).filter({ visible: true }).first().click();
    await t.reads('Values under an old key');
    await t.look('A set with problems', quiet);
    await t.press('Review');
    await t.reads('STRIPE_SECRET_KEY');
    await t.look('Values under an old key', quiet);

    for (const state of ['loading', 'locked', 'agent-too-old', 'refused']) {
      await t.openVault(`?env=${state}`);
      await t.look(`Env sets: ${state}`, quiet);
    }
    await t.page.getByRole('button', { name: /^orbit-api,/ }).filter({ visible: true }).first().click();
    await t.look('A set this phone refused', quiet);
  },

  async saved(t) {
    await t.open('{ this is not what was saved');
    await t.reads("Saved decks couldn't be loaded");
    await t.look('Damaged save');
    await t.press('Reset decks and computers');
    await t.look('Damaged save, reset?');
    await t.press('Reset now');
    await t.reads('Pair with the computer you code on');
  },
};

const { parts: WINDOW_PARTS, withAgent: WINDOW_WITH_AGENT } = windowParts({ PATIENCE, PARTS, savedState, work });
const FILES_PARTS = filesParts({ PATIENCE, work });

// The agent of this repository, dry, at home in the temporary folder, only on this computer

async function startAgent() {
  const home = path.join(work, 'home');
  fs.mkdirSync(path.join(home, '.authdeck'), { recursive: true });
  // Without this folder PowerShell writes its cache into the folder it was started in.
  // A name of its own, so no picture and no report carries the name of the computer it runs on.
  const settings = path.join(home, '.authdeck', 'agent.json');
  if (!fs.existsSync(settings)) fs.writeFileSync(settings, JSON.stringify({ name: 'Workbench' }), { mode: 0o600 });
  const local = path.join(home, 'AppData', 'Local');
  fs.mkdirSync(local, { recursive: true });
  // Only on this computer, and on Windows under a name of its own: the pipe of the agent is called
  // after the user there, whatever the home folder says, and a real agent may be running.
  const guard = path.join(work, 'only-here.mjs');
  const user = `look-${randomBytes(6).toString('hex')}`;
  fs.writeFileSync(
    guard,
    "import net from 'node:net';\nimport os from 'node:os';\nimport { syncBuiltinESMExports } from 'node:module';\nconst listen = net.Server.prototype.listen;\n" +
      "net.Server.prototype.listen = function (...a) { return listen.apply(this, a.map((v) => (v === '0.0.0.0' ? '127.0.0.1' : v))); };\n" +
      `const userInfo = os.userInfo;\nos.userInfo = (options) => ({ ...userInfo(options), username: '${user}' });\nsyncBuiltinESMExports();\n`,
  );
  const env = { ...process.env, HOME: home, USERPROFILE: home, AUTHDECK_HOME: path.join(home, '.authdeck'), LOCALAPPDATA: local, APPDATA: local, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home };
  const tsx = pathToFileURL(createRequire(path.join(agentDir, 'package.json')).resolve('tsx')).href;
  const script = (file, args, cwd = agentDir) =>
    spawn(process.execPath, ['--import', tsx, '--import', pathToFileURL(guard).href, file, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const run = (args) => script(path.join(agentDir, 'src', 'cli.ts'), args);
  /** Runs to the end and gives back what it wrote and its exit code. */
  const finished = (child) =>
    new Promise((resolve) => {
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      child.stderr.on('data', (d) => (text += d));
      child.once('exit', (code) => resolve({ code, text }));
    });
  const agent = run(['--dry-run', '--port', String(AGENT_PORT)]);
  let log = '';
  agent.stdout.on('data', (d) => (log += d));
  agent.stderr.on('data', (d) => (log += d));
  const until = Date.now() + 60_000;
  while (!(await fetch(`http://127.0.0.1:${AGENT_PORT}/authdeck/hello`).catch(() => null))?.ok) {
    if (Date.now() > until || agent.exitCode !== null) throw new Error(`The agent did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!log.includes('DRY RUN')) throw new Error('The agent is not in its dry-run mode');
  return {
    log: () => log,
    stop: () => stopped(agent),
    /** Opens pairing and gives back the PIN. */
    async pin() {
      const pair = run(['pair', '--port', String(AGENT_PORT)]);
      let text = '';
      pair.stdout.on('data', (d) => (text += d));
      pair.stderr.on('data', (d) => (text += d));
      for (let i = 0; i < 300; i++) {
        const found = /PIN\s+(\d{3}) (\d{3})/.exec(text);
        if (found) return { pin: found[1] + found[2], done: () => stopped(pair) };
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(`No PIN:\n${text}`);
    },
    /** What AuthDeck Agent hands its own deck: pairing opened, with the link of the QR code and the PIN. */
    async ticket() {
      const file = path.join(work, 'ticket.mts');
      const from = (name) => JSON.stringify(pathToFileURL(path.join(agentDir, 'src', `${name}.ts`)).href);
      fs.writeFileSync(
        file,
        `import { generatePairSecret, generatePin, loadConfig, loadLinkKey, updateConfig } from ${from('config')};\n` +
          `import { Pairing } from ${from('pairing')};\nimport { pairUrl } from ${from('banner')};\n` +
          'const home = process.env.AUTHDECK_HOME;\n' +
          'const pairing = new Pairing({ load: () => loadConfig(home), update: (change) => updateConfig(home, change), newPin: generatePin, newPairSecret: generatePairSecret });\n' +
          'const { pin, pairSecret, closesAt } = pairing.openWindow(60_000);\n' +
          `console.log(JSON.stringify({ pairUrl: pairUrl({ name: loadConfig(home).name, port: ${AGENT_PORT}, hosts: ['127.0.0.1'], linkKey: loadLinkKey(home).public, pairSecret }), pin, closesAt }));\n`,
      );
      const { code, text } = await finished(script(file, []));
      if (code !== 0) throw new Error(`No ticket:\n${text}`);
      return JSON.parse(text);
    },
    /** Unpairs every device, as a person at this computer would. */
    unpairAll: () => finished(run(['devices', '--revoke-all'])),
    /** `authdeck env ...` in a folder of its own. */
    env: (args, cwd) => finished(script(path.join(agentDir, 'src', 'envcli', 'main.ts'), ['env', ...args], cwd)),
  };
}

function stopped(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', resolve);
    child.kill();
  });
}

/** Pairs a phone or a tablet with the dry agent by its address and the PIN, up to the starter deck. */
async function pairByPin(t, agent) {
  await t.open({ ...savedState(t.scheme, { computers: 0 }) });
  await t.press('Enter address');
  await t.page.getByRole('textbox').filter({ visible: true }).last().fill(`127.0.0.1:${AGENT_PORT}`);
  await t.press(/Check|Continue|Next|Find|Connect/);
  await t.reads(/Type the PIN shown on/);
  const pairing = await agent.pin();
  for (const digit of pairing.pin) await t.press(digit);
  await t.button('Edit').waitFor({ timeout: 90_000 });
  await pairing.done();
}

/** The pictures of the README: the starter deck as it is after pairing, and a key being edited. */
const PICTURES = [
  ['phone-deck', 'phone', 'paper'],
  ['tablet-deck', 'tablet', 'paper'],
  ['tablet-ink', 'tablet', 'graphite'],
  ['tablet-edit', 'tablet on its side', 'paper', 'Save all'],
];

async function takePicture(t, file, edited) {
  const agent = await startAgent();
  try {
    await pairByPin(t, agent);
    if (edited) {
      await t.press('Edit');
      await t.button(new RegExp(`^${edited}`), false).click();
      await t.reads('When pressed');
    }
    // The signs of the programs arrive after the names of the keys, and the message about the pairing goes.
    await t.page.waitForTimeout(6000);
    await t.page.mouse.move(0, 0);
    await t.settle();
    await t.page.screenshot({ path: file });
  } finally {
    await agent.stop();
  }
}

/** Pairs for real with the dry agent and presses keys: what they say afterwards, and what happens when it goes. */
async function withComputer(t) {
  const agent = await startAgent();
  try {
    await pairByPin(t, agent);
    await t.look('The starter deck', { cut: [/…$/, /./] });
    await t.page.getByRole('tab', { name: /^Git/ }).click();
    await t.settle();
    // Its answer is held back for a moment, so the key is seen at work.
    const status = t.button(/^Status/, false);
    t.holdAnswers = 4000;
    await status.click();
    await t.page.locator('[role="button"][aria-label^="Status"][aria-busy="true"]').first().waitFor({ timeout: PATIENCE });
    await t.look('A key at work', { cut: [/./] });
    await t.reads(/^Status finished in/);
    t.holdAnswers = 0;
    await t.page.locator('[role="button"][aria-label^="Status"][aria-busy="true"]').first().waitFor({ state: 'detached', timeout: PATIENCE });
    t.expect(/git status/.test(agent.log()), 'the agent never heard of the key that was pressed');
    await t.look('After pressing a key', { cut: [/./] });
    await t.press('Show output');
    await t.reads('The command printed nothing.');
    await t.look('Output');
    await t.closeSheet();

    await t.press('Edit');
    await t.button(/^Pull/, false).click();
    await t.reads('When pressed');
    await t.press('Test on computer');
    await t.reads(/Exit code 0|Done|Worked|finished/i);
    await t.look('A key, tried', { cut: [/./] });
    await t.press('Open app', 'radio');
    await t.press('Choose');
    await t.page.getByRole('textbox', { name: 'Search apps' }).waitFor({ timeout: PATIENCE });
    await t.look('Choosing an app', { cut: [/./] });
    await t.closeSheet();
    await t.press('Open file or folder', 'radio');
    await t.press('Browse');
    await t.button('Use this folder').waitFor({ timeout: PATIENCE });
    await t.settle();
    await t.look('Choosing a folder', { cut: [/./] });
    await t.press('Cancel');
    await t.press(t.editsInSheet ? 'Close' : 'Done editing this key');
    await t.settle();
    await t.press('Done');

    await t.press('Settings');
    await t.look('Settings with a computer', { cut: [/^[0-9a-f:.]+$/] });
    await t.closeSheet();
    await agent.stop();
    await t.page.getByRole('button', { name: /offline|not connected|connecting|reconnecting/i }).first().waitFor({ timeout: 60_000 });
    await t.look('The computer went away', { cut: [/…$/, /./] });
  } finally {
    await agent.stop();
  }
}

/** The computer deck with a real agent, dry: pairing without typing, a real vault, a real env set, and an unpairing. */
async function withDeck(t) {
  const agent = await startAgent();
  try {
    await t.page.exposeFunction('lookTicket', () => agent.ticket());
    await WINDOW_WITH_AGENT(t, agent);
  } finally {
    await agent.stop();
  }
}

// All of it

async function main() {
  const unknown = only?.filter((name) => !(name in PARTS) && !(name in WINDOW_PARTS) && !(name in FILES_PARTS) && name !== 'computer' && name !== 'window computer') ?? [];
  if (unknown.length > 0) throw new Error(`There is no part called ${unknown.join(', ')}`);
  const servers = [await serve(buildWeb())];
  const pictures = option('pictures');
  const files = !pictures && Object.keys(FILES_PARTS).some((name) => !only || only.includes(name));
  if (files) servers.push(await serve(buildFiles(), FILES_PORT));
  const playwright = findPlaywright();
  const { chromium } = createRequire(import.meta.url)(playwright);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });

  const start = async (device, scheme) => {
    const { width, height, touch = false } = sizeOf(device);
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: pictures ? 2 : 1, hasTouch: touch, colorScheme: scheme === 'graphite' ? 'dark' : 'light', permissions: [] });
    const page = await context.newPage();
    const t = new Tour(page, device, scheme);
    if (device in WINDOWS) await page.addInitScript(fakeDeck);
    page.setDefaultTimeout(PATIENCE);
    page.on('pageerror', (e) => t.problem(`error: ${e.message.split('\n')[0]}`));
    page.on('console', (m) => {
      // A computer that is switched off refuses the connection; the browser writes that down itself.
      if (m.type() === 'error' && !/WebSocket connection|net::ERR_/.test(m.text())) t.problem(`console: ${m.text().slice(0, 240)}`);
    });
    page.on('request', (r) => {
      const url = new URL(r.url());
      if (/^(http|ws)s?:$/.test(url.protocol) && url.hostname !== '127.0.0.1') t.problem(`asks another computer: ${url.origin}`);
    });
    await context.route((url) => /^https?:$/.test(url.protocol) && url.hostname !== '127.0.0.1', (route) => route.abort());
    await context.routeWebSocket(/.*/, (socket) => {
      const computer = socket.connectToServer();
      computer.onMessage((message) => {
        if (t.holdAnswers > 0) setTimeout(() => socket.send(message), t.holdAnswers);
        else socket.send(message);
      });
    });
    return { context, t };
  };

  const run = async (device, scheme, name, part) => {
    const { context, t } = await start(device, scheme);
    try {
      await part(t);
    } catch (e) {
      const seen = await t.page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(-300)).catch(() => 'nothing');
      t.problem(`stopped here: ${e.message.split('\n').slice(0, 4).map((line) => line.trim()).join(' ')} On the screen: ${seen}`);
    }
    await context.close();
    const mine = t.count;
    console.log(`${mine === 0 ? 'ok ' : 'BAD'} ${device}, ${scheme}: ${name}${mine === 0 ? '' : ` (${mine})`}`);
  };

  const queue = [];
  try {
    for (const [name, device, scheme, edited] of pictures ? PICTURES : []) {
      await run(device, scheme, name, (t) => takePicture(t, path.join(pictures, `${name}.png`), edited));
    }
    for (const [device, scheme] of pictures ? [] : LOOKS) {
      if (onDevice && !onDevice.includes(device)) continue;
      for (const [name, part] of Object.entries({ ...PARTS, ...FILES_PARTS })) {
        if (name === 'audit' && device !== 'phone') continue;
        if (!only || only.includes(name)) queue.push(() => run(device, scheme, name, part));
      }
    }
    for (const [device, scheme] of pictures ? [] : WINDOW_LOOKS) {
      if (onDevice && !onDevice.includes(device)) continue;
      for (const [name, part] of Object.entries(WINDOW_PARTS)) {
        if (!only || only.includes(name)) queue.push(() => run(device, scheme, name, part));
      }
    }
    // A few at a time; the parts with the agent one after the other, since they share its port.
    await Promise.all(Array.from({ length: SIDE_BY_SIDE }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await next();
    }));
    if (!pictures && (!only || only.includes('computer'))) {
      for (const [device, scheme] of [['phone', 'paper'], ['tablet on its side', 'graphite']]) {
        if (!onDevice || onDevice.includes(device)) await run(device, scheme, 'computer', withComputer);
      }
    }
    if (!pictures && (!only || only.includes('window computer'))) {
      for (const [device, scheme] of [['window', 'paper'], ['small window', 'graphite']]) {
        if (!onDevice || onDevice.includes(device)) await run(device, scheme, 'window computer', withDeck);
      }
    }
  } finally {
    await browser.close();
    await Promise.all(servers.map((server) => new Promise((r) => server.close(r))));
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  // The same thing on many devices is told once.
  const told = new Map();
  for (const p of problems) {
    const line = `${p.where}: ${p.text}`;
    told.set(line, [...(told.get(line) ?? []), p.look]);
  }
  for (const [line, looks] of told) console.log(`- ${line}\n    ${[...new Set(looks)].join('; ')}`);
  console.log(`${checked} looks at screens, ${steps} steps, ${told.size} problems`);
  process.exitCode = told.size === 0 ? 0 : 1;
}

await main();

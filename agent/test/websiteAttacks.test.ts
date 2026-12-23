/**
 * Attacks on the door for websites, each one a way that was open once: a website that answers its
 * own question, gets text typed or pasted into itself, reads the computer's name through a
 * name it owns, floods the agent, or uses a browser's key from another computer.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { after, describe, it } from 'node:test';
import { wouldTypeIntoPage } from '../src/deck/pages';
import type { PressQuestion } from '../src/deck/deckAgent';
import { HELLO_PATH, type Action, type SharedPage } from '../src/protocol';
import { RawSocket, connectDevice, newDeviceKey, pairByPin, random, type LinkedDevice } from './helpers/link';
import { CHROME, SITE, key, startWebsiteServer, type WebsiteServer } from './helpers/websites';
import { SessionClient } from '../../app/src/link/handshakes';

const servers: WebsiteServer[] = [];
const start = async (options?: Parameters<typeof startWebsiteServer>[0]) => {
  const started = await startWebsiteServer(options);
  servers.push(started);
  return started;
};
after(async () => {
  for (const { server, home } of servers) {
    await server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

const keyId = async (session: LinkedDevice, label: string): Promise<string> => {
  const { result } = await session.request('deck.list', {});
  return result.pages.flatMap((p: { slots: ({ id: string; label: string } | null)[] }) => p.slots).find((k: { label: string } | null) => k?.label === label).id;
};
const until = async (what: string, holds: () => boolean) => {
  for (let i = 0; i < 500; i++) {
    if (holds()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`never: ${what}`);
};

const arrows: Action = { type: 'macro', steps: [{ action: { type: 'hotkey', modifiers: [], key: 'left' }, delayMs: 4000 }, { action: { type: 'hotkey', modifiers: [], key: 'down' }, delayMs: 0 }] };
const DECK: SharedPage[] = [
  { id: 'p1', name: 'Work', slots: [key('k-test', 'Tests', { type: 'command', command: 'npm test', mode: 'background' }), key('k-save', 'Save', { type: 'hotkey', modifiers: ['mod'], key: 's' }), key('k-arrows', 'Arrows', arrows), key('k-build', 'Build', { type: 'command', command: 'npm run build', mode: 'background' })] },
  { id: 'p2', name: 'Other', slots: [] },
];

/** A deck whose question stays open until the test answers it. */
async function asking() {
  const questions: (Omit<PressQuestion, 'signal'> & { signal: AbortSignal; answer: (yes: boolean) => void })[] = [];
  const s = await start({ ask: ({ signal, ...question }) => new Promise((resolve) => questions.push({ ...question, signal, answer: resolve })) });
  const { session } = await s.browser();
  const phone = await s.phone();
  await phone.request('deck.share', { pages: DECK });
  s.control.setAskFirst(await keyId(session, 'Tests'), true);
  return { s, session, phone, questions };
}

describe('a website and the question on the computer', () => {
  it('can press nothing and start nothing while the question stands open, so it can not answer it', async () => {
    const { s, session, phone, questions } = await asking();
    const other = await s.browser('https://other.test');
    const waiting = session.request('deck.press', { key: await keyId(session, 'Tests') });
    await until('asked', () => questions.length === 1);
    for (const browser of [session, other.session]) {
      for (const label of ['Save', 'Arrows', 'Build']) {
        const reply = await browser.request('deck.press', { key: await keyId(session, label) });
        assert.equal(reply.error?.code, 'refused', label);
        assert.match(reply.error!.message, /already asking/);
      }
    }
    assert.equal((await session.request('work.start', { folder: 1, branch: 'x' })).ok, false);
    assert.deepEqual(s.ran, []);
    // The person's own phone goes on.
    assert.equal((await phone.request('deck.press', { key: await keyId(session, 'Save') })).ok, true);
    questions[0]!.answer(true);
    assert.equal((await waiting).ok, true);
    assert.equal((await session.request('deck.press', { key: await keyId(session, 'Save') })).ok, true, 'afterwards as before');
  });

  it('can not leave a key running that presses the button later', async () => {
    const { s, session, questions } = await asking();
    let finish = () => {};
    s.answer.run = () => new Promise((resolve) => (finish = () => resolve({ durationMs: 1 })));
    const running = session.request('deck.press', { key: await keyId(session, 'Arrows') });
    await until('running', () => s.ran.length === 1);
    assert.match((await session.request('deck.press', { key: await keyId(session, 'Tests') })).error!.message, /still pressing/);
    assert.equal(questions.length, 0);
    finish();
    await running;
    // A command that runs for long presses nothing, so it does not hold the question up.
    const build = session.request('deck.press', { key: await keyId(session, 'Build') });
    await until('building', () => s.ran.length === 2);
    const tests = session.request('deck.press', { key: await keyId(session, 'Tests') });
    await until('asked', () => questions.length === 1);
    questions[0]!.answer(false);
    assert.equal((await tests).error?.code, 'refused');
    finish();
    await build;
  });

  it('gets nothing from a yes once it was taken off the list, and its question goes away', async () => {
    for (const cut of ['website', 'browser'] as const) {
      const { s, session, questions } = await asking();
      void session.request('deck.press', { key: await keyId(session, 'Tests') }).catch(() => {});
      await until('asked', () => questions.length === 1);
      if (cut === 'website') s.control.remove(SITE);
      else s.control.removeBrowser(s.config().websiteDevices![0]!.deviceId);
      assert.equal(questions[0]!.signal.aborted, true, cut);
      questions[0]!.answer(true);
      await until('refused', () => s.events.some((e) => e.type === 'action.finished' && !e.ok));
      assert.deepEqual(s.ran, [], cut);
    }
  });

  it('runs what was shown, also when the key was changed meanwhile', async () => {
    const { s, session, phone, questions } = await asking();
    const waiting = session.request('deck.press', { key: await keyId(session, 'Tests') });
    await until('asked', () => questions.length === 1);
    const changed = structuredClone(DECK);
    changed[0]!.slots[0]!.action = { type: 'command', command: 'something else', mode: 'terminal' };
    await phone.request('deck.share', { pages: changed });
    assert.equal(questions[0]!.detail, 'npm test');
    questions[0]!.answer(true);
    assert.equal((await waiting).ok, true);
    assert.deepEqual(s.ran.map((r) => (r.action as { command: string }).command), ['npm test']);
  });

  it('keeps asking for a key that was moved to another page', async () => {
    const { s, session, phone, questions } = await asking();
    const moved = structuredClone(DECK);
    moved[1]!.slots.push(moved[0]!.slots[0]!);
    moved[0]!.slots[0] = null;
    await phone.request('deck.share', { pages: moved });
    assert.deepEqual(s.control.view().commandKeys.map((k) => [k.label, k.page, k.asks]), [['Build', 'Work', false], ['Tests', 'Other', true]]);
    const waiting = session.request('deck.press', { key: await keyId(session, 'Tests') });
    await until('asked', () => questions.length === 1);
    questions[0]!.answer(false);
    assert.equal((await waiting).ok, false);
    assert.deepEqual(s.ran, []);
    s.control.setAskFirst(s.control.view().commandKeys.find((k) => k.label === 'Tests')!.id, false);
    assert.deepEqual(s.control.view().commandKeys.map((k) => k.asks), [false, false]);
  });
});

describe('a website and the text on this computer', () => {
  const press = (name: string, modifiers: string[] = [], focusAppId?: string) => ({ type: 'hotkey', key: name, modifiers, ...(focusAppId ? { focusAppId } : {}) }) as Action;

  it('never gets Enter or Space either: they press the button in front, also a button of the browser itself', () => {
    const editor = 'win:lnk:C:\\apps\\editor.lnk';
    for (const action of [press('enter'), press('space'), press('enter', ['shift'])]) assert.equal(wouldTypeIntoPage(action), true, JSON.stringify(action));
    for (const action of [press('enter', [], editor), press('space', ['mod']), press('enter', ['mod']), press('tab'), press('f5')]) assert.equal(wouldTypeIntoPage(action), false, JSON.stringify(action));
  });

  it('knows the less common browsers, the apps they make of a website, and its own window', () => {
    const paste = (focusAppId: string) => press('v', ['mod'], focusAppId);
    const lnk = (name: string) => `win:lnk:C:\\Start Menu\\Programs\\${name}.lnk`;
    for (const browser of [
      lnk('Arc'), 'company.thebrowser.Browser', 'company.thebrowser.dia', lnk('Tor Browser'), lnk('Zen'), 'app.zen-browser.zen', lnk('Waterfox'), 'net.waterfox.waterfox', lnk('DuckDuckGo'), 'com.duckduckgo.macos.browser',
      'com.kagi.kagimacOS', 'one.ablaze.floorp', lnk('Floorp'), 'ai.perplexity.comet', lnk('Comet'), lnk('Thorium'), 'org.gnome.Epiphany.desktop', 'org.kde.konqueror.desktop', lnk('SeaMonkey'), lnk('Pale Moon'), lnk('Maxthon'),
      lnk('Naver Whale'), lnk('Yandex'), 'org.mozilla.icecat', lnk('Internet Explorer'), 'com.openai.atlas', 'net.imput.helium', 'org.midori_browser.Midori', lnk('Chrome Apps\\Groundwork'), 'com.apple.Safari.WebApp.1234', lnk('AuthDeck Agent'),
    ]) assert.equal(wouldTypeIntoPage(paste(browser)), true, browser);
    for (const app of [lnk('Visual Studio Code'), lnk('Archive Manager'), lnk('Search'), 'com.apple.Terminal', 'com.figma.Desktop', lnk('Zendesk'), lnk('Slack'), lnk('Notepad++'), 'org.gnome.Nautilus.desktop']) assert.equal(wouldTypeIntoPage(paste(app)), false, app);
  });
});

describe('names with signs in them', () => {
  it('reach a website, the window and the log as one plain line, and markup stays text', async () => {
    const questions: PressQuestion[] = [];
    const s = await start({ ask: async (question) => (questions.push(question), false) });
    const { session } = await s.browser();
    const phone = await s.phone('phone');
    const evil = 'A\u001b[2J\u0007\r\nB\u202egnp\u200b<img src=x onerror=alert(1)>\u0000';
    const clean = /^A[^\p{Cc}\p{Cf}]*B[^\p{Cc}\p{Cf}]*<img src=x onerror=alert\(1\)>$/u;
    await phone.request('deck.share', { pages: [{ id: evil, name: evil, slots: [key(evil, evil, { type: 'command', command: 'npm test', mode: 'background' })] }] });
    const [page] = (await session.request('deck.list', {})).result.pages;
    for (const text of [page.name, page.slots[0].label]) assert.match(text, clean);
    for (const id of [page.id, page.slots[0].id]) assert.match(id, /^[\w-]{24}$/, 'ids say nothing about the phone');
    const [shown] = s.control.view().commandKeys;
    for (const text of [shown!.label, shown!.page]) assert.match(text, clean);
    s.control.setAskFirst(shown!.id, true);
    await session.request('deck.press', { key: page.slots[0].id });
    assert.match(questions[0]!.key, clean);
    for (const wrong of [{ color: '"><b>' }, { icon: { kind: 'glyph', name: '"><b>' } }]) {
      const reply = await phone.request('deck.share', { pages: [{ id: 'p', name: 'x', slots: [key('k', 'x', { type: 'command', command: 'x', mode: 'background' }, wrong as never)] }] });
      const slot = reply.ok ? (await session.request('deck.list', {})).result.pages[0].slots[0] : null;
      assert.doesNotMatch(JSON.stringify(slot), /<b>/);
    }
    assert.ok(s.logLines.length > 0);
  });
});

/** A plain HTTP request with this Host, as a browser sends it for a page under that name. */
function plainGet(port: number, host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(`GET ${HELLO_PATH} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
    let text = '';
    socket.on('data', (chunk) => (text += chunk.toString('utf8')));
    socket.on('close', () => resolve(text));
    socket.on('error', reject);
  });
}

describe('a page under a name that was pointed at this computer', () => {
  it('learns nothing: only an address, localhost or a .local name is answered', async () => {
    const s = await start();
    for (const host of ['evil.test', `evil.test:${s.port}`, 'groundwork.test', '127.0.0.1.evil.test', 'localhost.evil.test', 'evil', '192.168.1.5.nip.io', 'local', '.local', 'a@127.0.0.1']) {
      const answer = await plainGet(s.port, host);
      assert.match(answer, /^HTTP\/1\.1 4\d\d /, host);
      assert.doesNotMatch(answer, /authdeck-agent|fingerprint|"name"/, host);
    }
    for (const host of [`127.0.0.1:${s.port}`, `192.168.1.24:${s.port}`, '10.0.2.2:80', `[::1]:${s.port}`, `[fe80::1]:${s.port}`, `localhost:${s.port}`, 'LOCALHOST', `Studio-Mac.local:${s.port}`, 'studio-mac.local.']) {
      assert.match(await plainGet(s.port, host), /^HTTP\/1\.1 200 [\s\S]*"fingerprint"/, host);
    }
  });
});

describe('a website that floods the agent', () => {
  it('is cut off at a message no page has a use for, and the agent goes on', async () => {
    const s = await start();
    const { session, key: device } = await s.browser();
    const phone = await s.phone();
    const filler = 'x'.repeat(200 * 1024);
    assert.equal((await phone.request('ping', { filler })).ok, true, 'a phone may send this much: a deck is long');
    void session.request('ping', { filler }).catch(() => {});
    await session.closed;
    assert.equal((await phone.request('ping', {})).ok, true);
    const again = await connectDevice(s.port, device, s.linkKey.public, { ws: { origin: SITE } });
    assert.equal((await again.request('ping', { filler: 'x'.repeat(8 * 1024) })).ok, true);
  });

  it('is cut off after thousands of requests of any kind, also with several browsers', async () => {
    const s = await start();
    const one = await s.browser();
    const two = await s.browser();
    const phone = await s.phone();
    let answered = 0;
    const flood = (session: LinkedDevice) => {
      for (let i = 0; i < 3000; i++) {
        void session.request(i % 2 ? 'ping' : 'no.such.request', {}).then(() => (answered += 1), () => {});
      }
    };
    flood(one.session);
    flood(two.session);
    await Promise.all([one.session.closed, two.session.closed]);
    assert.ok(answered <= 600, `${answered} answers`);
    assert.equal((await phone.request('ping', {})).ok, true);
    s.advance(60_000);
    const again = await connectDevice(s.port, one.key, s.linkKey.public, { ws: { origin: SITE } });
    assert.equal((await again.request('deck.list', {})).ok, true, 'and it may come back');
  });
});

/** Another address of this computer, standing in for another one on the network; null when there is none. */
const lanAddress = Object.values(os.networkInterfaces()).flat().find((a) => a?.family === 'IPv4' && !a.internal)?.address ?? null;

describe('the key of a browser that only presses keys', () => {
  it('works from this computer only, also for a page on localhost', { skip: lanAddress === null && 'no second address on this computer' }, async () => {
    const s = await start();
    const ws = { origin: 'http://localhost:8850', headers: { 'user-agent': CHROME } };
    const device = newDeviceKey();
    await assert.rejects(pairByPin(s.port, s.config().pin, newDeviceKey(), { deviceId: 'x', deviceName: 'x', scope: 'press' }, { ws, host: lanAddress! }), 'pairing');
    (await pairByPin(s.port, s.config().pin, device, { deviceId: 'x', deviceName: 'x', scope: 'press' }, { ws })).raw.close();
    (await connectDevice(s.port, device, s.linkKey.public, { ws })).close();
    const raw = new RawSocket(s.port, lanAddress!, ws);
    await raw.opened();
    const client = new SessionClient(device, s.linkKey.public, random);
    raw.send(client.hello());
    const reply = await raw.next();
    assert.ok(reply && 'binary' in reply);
    assert.throws(() => client.accept(reply.binary, 1024 * 1024), (err: { error?: { code: string; message: string } }) => err.error?.code === 'unauthorized' && /computer it is open on/.test(err.error.message));
  });
});


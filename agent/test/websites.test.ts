/**
 * The promise of docs/agent.md "Websites": a website that was attacked can press the keys that are
 * there, start and look at work in the listed projects, and nothing else.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { wouldTypeIntoPage } from '../src/deck/pages';
import { COMPUTER_DECK_ORIGIN, type Action } from '../src/protocol';
import { ALL_METHODS, browserName, doorFor, isLoopbackAddress, websiteAddress, websiteMayCall } from '../src/websites';
import { HELLO_PATH, WEBSITE_METHODS } from '../src/protocol';
import { LinkedDevice, RawSocket, connectDevice, newDeviceKey, pairByPin, pairByQr, type Reply } from './helpers/link';
import { CHROME, PAGES, SITE, key, startWebsiteServer, type WebsiteServer } from './helpers/websites';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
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

/** What the HTTP server says to a WebSocket from this website: 101 when it gets in. */
function knock(port: number, origin: string | undefined, host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve) => {
    const raw = new RawSocket(port, host, origin === undefined ? {} : { origin });
    raw.socket.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      raw.socket.terminate();
    });
    raw.socket.on('error', () => {});
    raw.socket.on('open', () => {
      resolve(101);
      raw.close();
    });
  });
}

const refusal = async (attempt: Promise<unknown>): Promise<{ code: string; message: string }> => {
  try {
    await attempt;
  } catch (err) {
    // In the clear before a key is agreed, else inside the handshake (LinkRefusal).
    const said = err as { refusal?: { code: string; message: string }; error?: { code: string; message: string } };
    return said.refusal ?? said.error ?? { code: 'other', message: (err as Error).message };
  }
  return { code: 'accepted', message: '' };
};

const keyId = async (session: LinkedDevice, label: string): Promise<string> => {
  const { result } = await session.request('deck.list', {});
  return result.pages.flatMap((p: { slots: ({ id: string; label: string } | null)[] }) => p.slots).find((k: { label: string } | null) => k?.label === label).id;
};

describe('which websites get in', () => {
  it('takes only the exact https address of a website', () => {
    assert.equal(websiteAddress(' https://Groundwork.test/deck?x=1#y '), SITE);
    assert.equal(websiteAddress('https://groundwork.test:443'), SITE);
    assert.equal(websiteAddress('https://groundwork.test:8443'), 'https://groundwork.test:8443');
    // A name that only looks right is shown as what it is.
    assert.equal(websiteAddress('https://gr\u043eundwork.test'), 'https://xn--grundwork-12h.test');
    for (const bad of ['', 'groundwork.test', 'http://groundwork.test', 'null', '*', 'https://*.test', 'https://', 'https://groundwork.test@evil.test', 'https://a:b@groundwork.test', 'wss://groundwork.test', 'javascript:alert(1)', 'https://localhost:3000', 'https://127.0.0.1', 'https://a b.test', 'https://a\u202e.test', `https://${'a'.repeat(400)}.test`]) {
      assert.throws(() => websiteAddress(bad), Error, bad);
    }
  });

  it('opens a door by the exact Origin only', () => {
    const list = [SITE];
    assert.deepEqual(doorFor(undefined, list), { kind: 'app' });
    assert.deepEqual(doorFor(SITE, list), { kind: 'website', origin: SITE });
    assert.deepEqual(doorFor('http://localhost:8081', list), { kind: 'local', origin: 'http://localhost:8081' });
    for (const origin of ['null', '', 'http://groundwork.test', 'https://groundwork.test.', 'https://groundwork.test:444', 'https://www.groundwork.test', 'https://groundwork.test.evil.test', 'https://evil.test/https://groundwork.test', 'HTTPS://groundwork.test', `${SITE}/`, `${SITE}, https://evil.test`, 'file://', 'chrome-extension://abcdef', 'https://localhost.evil.test']) {
      assert.equal(doorFor(origin, list), null, origin);
    }
    // Damaged or edited by hand: an entry that is no https address opens nothing.
    for (const listed of ['null', 'http://groundwork.test', '*']) assert.equal(doorFor(listed, [listed]), null, listed);
  });

  it('knows this computer and the browser names', () => {
    for (const here of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.1.2.3']) assert.equal(isLoopbackAddress(here), true, here);
    for (const away of [undefined, '', '192.168.1.5', '::ffff:192.168.1.5', '10.127.0.1', '127.0.0.1.evil']) assert.equal(isLoopbackAddress(away), false, String(away));
    assert.equal(browserName(CHROME), 'Chrome');
    assert.equal(browserName(`${CHROME} Edg/140.0`), 'Edge');
    assert.equal(browserName('Phone of the owner'), 'Browser');
    assert.equal(browserName(undefined), 'Browser');
  });

  it('refuses every website while the list is empty, and everything but the listed one after', async () => {
    const s = await start();
    assert.deepEqual(s.control.view().websites, []);
    assert.equal(await knock(s.port, SITE), 403);
    s.control.add(SITE);
    assert.equal(await knock(s.port, SITE), 101);
    for (const origin of ['null', 'http://groundwork.test', 'https://evil.test', 'https://groundwork.test:444', 'https://groundwork.test.evil.test']) assert.equal(await knock(s.port, origin), 403, origin);
    assert.equal(await knock(s.port, undefined), 101, 'phones and tablets as before');
    assert.equal(await knock(s.port, 'http://localhost:8081'), 101, 'the browser build of the app as before');
    s.control.remove(SITE);
    assert.equal(await knock(s.port, SITE), 403, 'taken off the list, at once');
  });

  it('gives the name and key of the computer only to a listed website', async () => {
    const s = await start();
    const hello = (origin: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${s.port}${HELLO_PATH}`, { ...init, headers: { origin, 'access-control-request-private-network': 'true' } });
    for (const origin of [SITE, 'null', 'https://evil.test']) assert.equal((await hello(origin)).headers.get('access-control-allow-origin'), null, origin);
    s.control.add(SITE);
    const told = await hello(SITE);
    assert.equal(told.headers.get('access-control-allow-origin'), SITE);
    assert.deepEqual(((await told.json()) as { features: string[] }).features, ['deck', 'start-work', 'site-keys'], 'nothing about env sets or files');
    assert.equal((await hello(SITE, { method: 'OPTIONS' })).headers.get('access-control-allow-private-network'), 'true');
    assert.equal((await hello('https://evil.test', { method: 'OPTIONS' })).headers.get('access-control-allow-private-network'), null);
  });

  it('shows a refused website in the window to be confirmed, never more than three, and only real addresses', async () => {
    const s = await start();
    for (const origin of ['null', 'http://groundwork.test']) await knock(s.port, origin);
    assert.deepEqual(s.control.view().asked, []);
    for (const n of [1, 2, 3, 4]) await knock(s.port, `https://site-${n}.test`);
    assert.deepEqual(s.control.view().asked, ['https://site-4.test', 'https://site-3.test', 'https://site-2.test']);
    assert.deepEqual(s.control.view().websites, [], 'asking puts nothing on the list');
    s.control.add('https://site-3.test');
    assert.deepEqual(s.control.view().asked, ['https://site-4.test', 'https://site-2.test']);
    s.advance(11 * 60_000);
    assert.deepEqual(s.control.view().asked, []);
  });
});

describe('pairing a website', () => {
  it('needs the PIN of a window opened for exactly this website', async () => {
    const s = await start();
    s.control.add(SITE);
    s.control.add('https://other.test');
    const pair = (origin: string | undefined, pin: string, scope?: 'press') => refusal(pairByPin(s.port, pin, newDeviceKey(), { deviceId: 'x', deviceName: 'x', ...(scope ? { scope } : {}) }, origin === undefined ? {} : { ws: { origin } }).then((p) => p.raw.close()));

    // The window for phones is open the whole time: its PIN is nothing to a website.
    assert.equal((await pair(SITE, s.config().pin)).code, 'locked');
    const window = s.control.showPin(SITE);
    assert.equal(window.site, SITE);
    assert.equal((await pair('https://other.test', window.pin)).code, 'locked', 'the PIN of another website');
    assert.equal((await pair(undefined, window.pin)).code, 'locked', 'a phone or program on the network can not use it');
    assert.equal((await pair('http://localhost:8081', window.pin)).code, 'locked', 'nor a page on this computer');
    assert.equal((await refusal(pairByQr(s.port, s.linkKey.public, window.pairSecret, newDeviceKey(), { deviceId: 'x', deviceName: 'x' }))).code, 'unauthorized', 'its QR secret is worth nothing');
    assert.equal((await refusal(pairByQr(s.port, s.linkKey.public, window.pairSecret, newDeviceKey(), { deviceId: 'x', deviceName: 'x' }, { ws: { origin: SITE } }))).code, 'locked', 'and no website pairs by a secret');
    assert.equal(s.config().websiteDevices, undefined);
    assert.equal((await pair(SITE, window.pin)).code, 'accepted');
    assert.equal(s.config().devices.length, 0, 'an older agent reading this file sees no full device');
    assert.deepEqual(s.config().websiteDevices!.map((d) => [d.site, d.deviceName]), [[SITE, 'Browser']], 'named by the agent, not by the page');
    assert.equal((await pair(SITE, window.pin)).code, 'locked', 'one PIN, one browser');
  });

  it('counts wrong PINs from a website like any other', async () => {
    const s = await start();
    s.control.add(SITE);
    const first = s.control.showPin(SITE);
    const wrong = first.pin === '000000' ? '000001' : '000000';
    for (let i = 0; i < 3; i++) await refusal(pairByPin(s.port, wrong, newDeviceKey(), { deviceId: 'x', deviceName: 'x' }, { ws: { origin: SITE } }));
    assert.notEqual(s.config().pin, first.pin);
    assert.match((await refusal(pairByPin(s.port, s.config().pin, newDeviceKey(), { deviceId: 'x', deviceName: 'x' }, { ws: { origin: SITE } }))).message, /paused/);
  });

  it('a stolen browser key is worth nothing outside its own website', async () => {
    const s = await start();
    const { session, key: stolen } = await s.browser();
    s.control.add('https://other.test');
    for (const ws of [undefined, { origin: 'https://other.test' }, { origin: 'http://localhost:8081' }]) assert.equal((await refusal(connectDevice(s.port, stolen, s.linkKey.public, { ws }))).code, 'unauthorized');
    session.close();
    // And a phone's key gives a website nothing.
    const phoneKey = newDeviceKey();
    (await s.phone('phone', phoneKey)).close();
    assert.equal((await refusal(connectDevice(s.port, phoneKey, s.linkKey.public, { ws: { origin: SITE } }))).code, 'unauthorized');
  });

  it('a phone can not call itself a website, and a page on this computer can ask for less', async () => {
    const s = await start();
    assert.equal((await refusal(pairByPin(s.port, s.config().pin, newDeviceKey(), { deviceId: 'web:1', deviceName: 'x' }))).code, 'bad_request');
    const device = newDeviceKey();
    const ws = { origin: 'http://localhost:8850' };
    (await pairByPin(s.port, s.config().pin, device, { deviceId: 'x', deviceName: 'x', scope: 'press' }, { ws })).raw.close();
    const session = await connectDevice(s.port, device, s.linkKey.public, { ws });
    assert.equal((await session.request('fs.list', {})).error?.code, 'not_allowed');
    assert.equal((await session.request('deck.list', {})).ok, true);
    assert.equal((await refusal(connectDevice(s.port, device, s.linkKey.public))).code, 'unauthorized');
  });

  it('taking the website off the list cuts its browsers off and forgets them', async () => {
    const s = await start();
    const { session, key: device } = await s.browser();
    s.control.remove(SITE);
    await session.closed;
    s.control.add(SITE);
    assert.equal((await refusal(connectDevice(s.port, device, s.linkKey.public, { ws: { origin: SITE } }))).code, 'unauthorized', 'back on the list it has to pair again');
  });
});

describe('what an attacked website can do', () => {
  /** Every request type in the agent's own code, so one added later can't be missed here. */
  const methodsInCode = [...new Set(['server.ts', 'deck/deckAgent.ts', 'env/deviceMethods.ts', 'env/envAgent.ts', 'env/joins.ts', 'transfer/service.ts', 'protocol.ts'].flatMap((file) => {
    const source = fs.readFileSync(path.join(SRC, file), 'utf8');
    return [...source.matchAll(/(?:case |^ {2})'([a-z]+(?:\.[a-z]+)+)'/gm)].map((m) => m[1]!);
  }))];

  it('the allow list holds every request type of the agent, and allows exactly the eight', () => {
    const events = ['apps.changed', 'vault.changed', 'deck.changed', 'deck.state', 'deck.wanted', 'env.request.ended', 'env.request', 'env.changed', 'file.offered'];
    const missing = methodsInCode.filter((m) => !(ALL_METHODS as string[]).includes(m) && !events.includes(m) && !/^(?:vault|env)\.join\.(?:requested|challenged|revealed|finished|cancelled|canceled|ended|offer|claim)$/.test(m));
    assert.deepEqual(missing.filter((m) => !/^env\./.test(m)), []);
    assert.deepEqual(ALL_METHODS.filter(websiteMayCall).sort(), [...WEBSITE_METHODS].sort());
    assert.ok(ALL_METHODS.length >= 35);
    for (const odd of ['', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'PING', 'ping ', 'deck.press\u0000', 'run']) assert.equal(websiteMayCall(odd), false, odd);
  });

  it('every other request is refused with the same answer and touches nothing', async () => {
    const s = await start();
    const { session } = await s.browser();
    s.touched.length = 0;
    const tempting: Record<string, unknown> = {
      action: { type: 'command', command: 'calc', mode: 'terminal' }, path: '~', ids: ['x'], refresh: true, vaultId: 'v', entries: [], pages: PAGES, key: 'x', watch: true, members: [], setId: 's', grantId: 'g', request: {},
    };
    const refused = [...ALL_METHODS.filter((m) => !websiteMayCall(m)), ...methodsInCode.filter((m) => !websiteMayCall(m)), 'no.such.method', '__proto__', 'constructor', '', 'Run', 'deck.', 'work.delete'];
    const answers = new Set<string>();
    for (const method of refused) {
      const reply = await session.request(method, tempting);
      assert.equal(reply.ok, false, method);
      answers.add(JSON.stringify(reply.error));
    }
    assert.equal(answers.size, 1, 'a website can not even tell which requests exist');
    assert.match([...answers][0]!, /not_allowed/);
    assert.deepEqual(s.ran, []);
    assert.deepEqual(s.touched, [], 'no vault, no program list, no folder, no env set, no file, no window in front');
    assert.equal(s.events.some((e) => e.type === 'action.started'), false);
  });

  it('odd shapes of a request are refused too', async () => {
    const s = await start();
    const { session } = await s.browser();
    const send = (text: string) => session.channel.seal(text).forEach((frame) => session.raw.send(frame));
    for (const text of ['[]', 'null', '"run"', '{"id":"1"}', '{"id":1,"method":"run"}', '{"id":"z","method":["run"],"params":{}}', '{"id":"z","method":{"toString":"run"}}', '{"id":"z","method":"ping","method":"run","params":{"action":{"type":"url","url":"https://evil.test"}}}', 'not json']) send(text);
    assert.equal((await session.request('ping', {})).ok, true);
    assert.deepEqual(s.ran, []);
  });

  it('sees names, signs, colours and state, and nothing of what is behind them', async () => {
    const s = await start();
    const { session } = await s.browser();
    const phone = await s.phone();
    assert.deepEqual((await phone.request('deck.share', { pages: PAGES })).result, { wanted: true });
    const heard = JSON.stringify([(await session.request('deck.list', {})).result, session.agent, session.events]);
    assert.doesNotMatch(heard, /hidden|secret-app|"(?:action|command|appId|path|cwd|url)"/);
    const { pages } = (await session.request('deck.list', {})).result;
    assert.equal(pages[0].from, 'phone');
    assert.deepEqual(pages[0].slots.map((k: { label: string } | null) => k?.label ?? null), ['Tests', 'Command', null, 'Editor', 'Open a link', 'Open', 'Save', null, null, null, 'Release']);
    assert.deepEqual(Object.keys(pages[0].slots[0]).sort(), ['asks', 'color', 'icon', 'id', 'label', 'last']);
    const editor = await keyId(session, 'Editor');
    const icons = (await session.request('deck.icons', { keys: [editor, 'win:lnk:C:\\hidden\\editor.lnk', '__proto__'] })).result.icons;
    assert.deepEqual(Object.keys(icons), [editor], 'a picture for a key, never for a program it names itself');
    // Texts a key would type into the browser are not even kept on the computer.
    assert.doesNotMatch(fs.readFileSync(path.join(s.home, 'deck.json'), 'utf8'), /hidden-text-password|123123/);
  });

  it('never gets a key that types or pastes into the page in front', () => {
    const editor = 'win:lnk:C:\\apps\\editor.lnk';
    const press = (key: string, modifiers: string[] = [], focusAppId?: string) => ({ type: 'hotkey', key, modifiers, ...(focusAppId ? { focusAppId } : {}) }) as Action;
    const text = (value: string): Action => ({ type: 'text', text: value });
    const steps = (...actions: Action[]) => ({ type: 'macro', steps: actions.map((action) => ({ action, delayMs: 0 })) }) as Action;
    const launch: Action = { type: 'launch', appId: editor, appName: 'Editor' };
    const hidden = [text('x'), text(''), press('v', ['mod']), press('v', ['ctrl', 'shift']), press('v', ['meta']), press('a'), press('7', ['shift']), press('/'), steps(press('s', ['mod'], editor), launch, text('x')), steps(launch, press('v', ['mod']))];
    for (const browser of ['win:lnk:C:\\apps\\Google Chrome.lnk', 'com.apple.Safari', 'org.mozilla.firefox', 'company.thebrowser.Browser', 'win:lnk:C:\\apps\\Microsoft Edge.lnk']) hidden.push(press('v', ['mod'], browser), steps(press('l', ['mod'], browser), text('x')));
    for (const action of hidden) assert.equal(wouldTypeIntoPage(action), true, JSON.stringify(action));
    for (const action of [press('s', ['mod']), press('v', ['alt']), press('enter'), press('space'), press('f5'), press('v', ['mod'], editor), press('a', [], editor), steps(press('l', ['mod'], editor), text('x')), launch]) assert.equal(wouldTypeIntoPage(action), false, JSON.stringify(action));
  });

  it('presses the stored key, whatever else it sends', async () => {
    const s = await start();
    const { session } = await s.browser();
    await (await s.phone()).request('deck.share', { pages: PAGES });
    s.answer.run = async () => ({ durationMs: 7, exitCode: 0, output: 'all green', note: 'C:\\hidden opened' });
    const reply = await session.request('deck.press', { key: await keyId(session, 'Tests'), action: { type: 'command', command: 'evil', mode: 'terminal' }, cwd: 'C:\\evil', label: 'evil', params: { cwd: 'x' }, command: 'evil', args: ['evil'] });
    assert.deepEqual(reply.result, { durationMs: 7, exitCode: 0, output: 'all green' });
    assert.deepEqual(s.ran, [{ action: (PAGES[0]!.slots[0] as { action: unknown }).action, cwd: 'C:\\hidden\\folder' }]);
    for (const wrong of [undefined, null, 1, {}, [], '', 'k-command', '__proto__', { id: await keyId(session, 'Tests') }, [await keyId(session, 'Tests')], PAGES[0]!.slots[0]]) {
      assert.equal((await session.request('deck.press', { key: wrong })).ok, false);
      s.advance(1000);
    }
    assert.equal(s.ran.length, 1);
  });

  it('a failed key says so without a path or a command', async () => {
    const s = await start();
    const { session } = await s.browser();
    await (await s.phone()).request('deck.share', { pages: PAGES });
    const id = await keyId(session, 'Tests');
    s.answer.run = async () => {
      throw new Error('spawn C:\\hidden\\thing.exe ENOENT');
    };
    const reply = await session.request('deck.press', { key: id });
    assert.equal(reply.ok, false);
    assert.doesNotMatch(JSON.stringify([reply, session.events]), /hidden/);
    assert.equal((await session.request('deck.list', {})).result.pages[0].slots[0].last.state, 'failed');
  });

  it('can not flood the computer, not even with several browsers', async () => {
    const s = await start();
    const one = await s.browser();
    const two = await s.browser();
    await (await s.phone()).request('deck.share', { pages: PAGES });
    const id = await keyId(one.session, 'Save');
    const replies: Reply[] = [];
    for (let i = 0; i < 40; i++) replies.push(await (i % 2 ? one : two).session.request('deck.press', { key: id }));
    assert.equal(s.ran.length, 12);
    assert.equal(replies.at(-1)!.error?.code, 'rate_limited');
    let finish = () => {};
    s.answer.run = () => new Promise((resolve) => (finish = () => resolve({ durationMs: 1 })));
    s.advance(60_000);
    const running = one.session.request('deck.press', { key: id });
    await one.session.event('deck.state');
    assert.match((await two.session.request('deck.press', { key: id })).error!.message, /still running/);
    finish();
    assert.equal((await running).ok, true);
  });

  it('hears of its deck only: no window in front, no programs, no vault, no env sets, no files', async () => {
    const s = await start();
    const { session } = await s.browser();
    const phone = await s.phone();
    await phone.event('focus');
    s.server.broadcast('focus', { supported: true, appId: 'secret-app', name: 'Secret app' });
    s.server.broadcast('apps.changed', {});
    s.server.broadcast('vault.changed', { vaultId: 'v' });
    const browserId = s.config().websiteDevices![0]!.deviceId;
    for (const deviceId of [browserId, 'phone']) s.sendFileEvent(deviceId, { offerId: 'o', name: 'hidden.pdf', size: 1 });
    await phone.request('deck.share', { pages: PAGES });
    await session.event('deck.changed');
    await session.request('deck.press', { key: await keyId(session, 'Save') });
    await session.event('deck.state');
    assert.deepEqual([...new Set(session.events.map((e) => e.event))].sort(), ['deck.changed', 'deck.state']);
    assert.equal(s.touched.includes(`files.signedIn ${browserId}`), false, 'files wait for phones, never for a browser');
    for (const event of ['vault.changed', 'file.offered']) assert.equal(phone.events.some((e) => e.event === event), true, 'a phone hears it as before');
    assert.equal(phone.events.some((e) => e.event === 'deck.state'), false, 'and nothing new it did not ask for');
    session.close();
    phone.close();
  });
});

describe('the agent\'s own list of what ran', () => {
  it('names the website, also for what was refused', async () => {
    const s = await start();
    const { session } = await s.browser();
    const phone = await s.phone();
    await phone.request('deck.share', { pages: PAGES });
    s.control.setAskFirst(await keyId(session, 'Tests'), true);
    await session.request('deck.press', { key: await keyId(session, 'Save') });
    await session.request('deck.press', { key: await keyId(session, 'Tests') });
    await phone.request('run', { action: { type: 'url', url: 'https://example.test' } });
    const started = s.events.filter((e) => e.type === 'action.started');
    assert.deepEqual(started.map((e) => [e.site, e.deviceName, e.title]), [[SITE, 'Chrome', 'Save'], [SITE, 'Chrome', 'Tests'], [undefined, 'phone', 'Open link']]);
    assert.equal(new Set(started.map((e) => e.actionId)).size, 3);
    const refused = s.events.find((e) => e.type === 'action.finished' && e.actionId === started[1]!.actionId);
    assert.equal(refused?.type === 'action.finished' && !refused.ok && refused.failure.code, 'refused');
    assert.ok(s.logLines.some((line) => line.includes(SITE) && line.includes('hotkey')));
  });
});

describe('ask here first', () => {
  const askServer = async (ask: NonNullable<Parameters<typeof startWebsiteServer>[0]>['ask'], extra = {}) => {
    const s = await start({ ask, ...extra });
    const { session } = await s.browser();
    const phone = await s.phone();
    await phone.request('deck.share', { pages: PAGES });
    return { s, session, phone };
  };

  it('asks with the real command and the website, and runs only after yes', async () => {
    const questions: { site: string; key: string; title: string; detail: string }[] = [];
    let yes = false;
    const { s, session, phone } = await askServer(async ({ signal, ...question }) => (void signal, questions.push(question), yes));
    for (const label of ['Tests', 'Release']) s.control.setAskFirst(await keyId(session, label), true);
    const id = await keyId(session, 'Tests');
    assert.equal((await session.request('deck.list', {})).result.pages[0].slots[0].asks, true);
    assert.equal((await session.request('deck.press', { key: id })).error?.code, 'refused');
    assert.deepEqual(s.ran, []);
    assert.match((await session.request('deck.press', { key: id })).error!.message, /a moment ago/, 'no does not come straight back');
    assert.equal(questions.length, 1);
    s.advance(20_000);
    yes = true;
    assert.equal((await session.request('deck.press', { key: id })).ok, true);
    assert.equal(s.ran.length, 1);
    assert.deepEqual(questions[1], { site: SITE, key: 'Tests', title: 'Command', detail: 'npm run hidden-command' });
    await session.request('deck.press', { key: await keyId(session, 'Release') });
    assert.equal(questions[2]!.detail, 'Command in terminal: hidden-macro-command\nOpen link: https://hidden.test/two');
    // The person's own phone is not asked.
    assert.equal((await phone.request('deck.press', { key: id })).ok, true);
    assert.equal(questions.length, 3);
  });

  it('is refused without a window, after a minute without an answer, and while another question is open', async () => {
    const without = await askServer(undefined);
    without.s.control.setAskFirst(await keyId(without.session, 'Tests'), true);
    assert.match((await without.session.request('deck.press', { key: await keyId(without.session, 'Tests') })).error!.message, /no window open/);
    assert.deepEqual(without.s.ran, []);

    let aborted = false;
    const { s, session } = await askServer(({ signal }) => new Promise(() => signal.addEventListener('abort', () => (aborted = true))), { askTimeoutMs: 150 });
    for (const label of ['Tests', 'Release']) s.control.setAskFirst(await keyId(session, label), true);
    const [test, release] = [await keyId(session, 'Tests'), await keyId(session, 'Release')];
    const waiting = session.request('deck.press', { key: test });
    assert.match((await session.request('deck.press', { key: release })).error!.message, /already asking/);
    assert.match((await waiting).error!.message, /Nobody answered/);
    assert.equal(aborted, true, 'the question goes away');
    assert.deepEqual(s.ran, []);
  });

  it('a mark from the phone counts too, and a website can not take a mark away', async () => {
    const s = await start({ ask: async () => false });
    const { session } = await s.browser();
    const pages = [{ ...PAGES[0]!, slots: [key('k', 'Marked', { type: 'command', command: 'x', mode: 'terminal' }, { ask: true })] }];
    await (await s.phone()).request('deck.share', { pages });
    assert.equal((await session.request('deck.press', { key: await keyId(session, 'Marked'), ask: false, asks: false })).error?.code, 'refused');
    assert.deepEqual(s.control.view().commandKeys.map((k) => [k.label, k.command, k.asks, k.askedByDevice]), [['Marked', 'x', true, true]]);
  });
});

describe('the computer deck beside websites', () => {
  const origin = { ws: { origin: COMPUTER_DECK_ORIGIN } };
  const pairDeck = async (s: WebsiteServer, deviceId = 'deck') => {
    const device = newDeviceKey();
    // Its window opens pairing for it, as for a phone (desktop/src/main/deck/pairingTicket.ts).
    const { pairSecret } = s.pairing.openWindow();
    const session = await pairByQr(s.port, s.linkKey.public, pairSecret, device, { deviceId, deviceName: 'Workbench', form: 'computer' }, origin);
    return { session, device };
  };

  it('shares its keys as a phone does: a website sees them beside those of the phone, and presses them', async () => {
    const s = await start();
    const { session } = await s.browser();
    const deck = await pairDeck(s);
    assert.equal((await deck.session.request('focus.get', {})).ok, true, 'the deck is a whole device');
    assert.ok(deck.session.agent.features?.includes('file-transfer'));
    const page = { id: 'here', name: 'On this computer', slots: [key('k1', 'Build', { type: 'command', command: 'hidden-build', mode: 'background' }), key('k2', 'Greeting', { type: 'text', text: 'hidden-greeting' }), key('k3', 'Find', { type: 'hotkey', modifiers: ['mod', 'shift'], key: 'f' })] };
    assert.deepEqual((await deck.session.request('deck.share', { pages: [page] })).result, { wanted: true });
    await (await s.phone()).request('deck.share', { pages: PAGES });
    const { pages } = (await session.request('deck.list', {})).result;
    assert.deepEqual(pages.map((p: { name: string; from: string }) => [p.name, p.from]), [['On this computer', 'Workbench'], ['Every kind', 'phone']]);
    assert.deepEqual(pages[0].slots.map((k: { label: string } | null) => k?.label ?? null), ['Build', null, 'Find']);
    assert.doesNotMatch(JSON.stringify(pages), /hidden/);
    assert.equal((await session.request('deck.press', { key: await keyId(session, 'Build') })).ok, true);
    assert.deepEqual(s.ran.map((r) => r.action), [page.slots[0]!.action]);
    // Gone with the deck: unpaired, its keys go from every website.
    s.pairing.revoke('deck');
    s.control.setAskFirst('none', false);
    assert.deepEqual((await session.request('deck.list', {})).result.pages.map((p: { name: string }) => p.name), ['Every kind']);
  });

  it('never pairs in a window for a website, never asks for less, and its key is worth nothing to a website', async () => {
    const s = await start();
    s.control.add(SITE);
    const { pin, pairSecret } = s.control.showPin(SITE);
    const request = { deviceId: 'deck', deviceName: 'Workbench', form: 'computer' as const };
    assert.equal((await refusal(pairByPin(s.port, pin, newDeviceKey(), request, origin))).code, 'locked');
    assert.equal((await refusal(pairByQr(s.port, s.linkKey.public, pairSecret, newDeviceKey(), request, origin))).code, 'unauthorized');
    assert.equal(s.config().pairingFor, SITE, 'the website still waits for its PIN');
    const { session, device } = await pairDeck(s);
    session.close();
    assert.equal((await refusal(connectDevice(s.port, device, s.linkKey.public, { ws: { origin: SITE } }))).code, 'unauthorized');
    const { key: browserKey } = await s.browser();
    assert.equal((await refusal(connectDevice(s.port, browserKey, s.linkKey.public, origin))).code, 'unauthorized', 'nor a browser\'s key to the deck');
  });
});

describe('the shared keys on the computer', () => {
  it('are kept only while a website is allowed, and only for paired devices', async () => {
    const s = await start();
    const file = path.join(s.home, 'deck.json');
    const phone = await s.phone();
    assert.deepEqual((await phone.request('deck.share', { pages: PAGES })).result, { wanted: false });
    assert.equal(fs.existsSync(file), false);
    s.control.add(SITE);
    assert.deepEqual((await phone.event('deck.wanted')).data, { wanted: true });
    await phone.request('deck.share', { pages: PAGES });
    assert.equal(fs.existsSync(file), true);
    s.control.remove(SITE);
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual((await phone.request('deck.list', {})).result.pages, []);
  });

  it('takes no page that is not one', async () => {
    const s = await start();
    s.control.add(SITE);
    const phone = await s.phone();
    const good = PAGES[0]!;
    for (const pages of ['x', {}, [null], [{}], [{ ...good, slots: 'x' }], [{ ...good, slots: [{ id: 'k' }] }], [{ ...good, slots: [key('k', 'x', { type: 'evil' } as never)] }], [{ ...good, slots: new Array(500).fill(null) }], new Array(101).fill(good), [{ ...good, cwd: 5 }]]) {
      assert.equal((await phone.request('deck.share', { pages })).error?.code, 'bad_request', JSON.stringify(pages).slice(0, 80));
    }
    assert.deepEqual((await phone.request('deck.list', {})).result.pages, []);
  });
});

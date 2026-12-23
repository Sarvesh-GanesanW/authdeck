/** Keys a website offers to the phone: what they can do, and above all what a website cannot do with them. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { windowsActions } from '../src/actions/windows';
import { ActionRunner } from '../src/actions/runner';
import { AppCatalog } from '../src/apps/catalog';
import { SiteKeys, MAX_SITE_KEYS } from '../src/deck/siteKeys';
import { SITE, startWebsiteServer, type WebsiteServer } from './helpers/websites';

const servers: WebsiteServer[] = [];
const start = async () => {
  const s = await startWebsiteServer();
  servers.push(s);
  return s;
};
after(async () => {
  for (const { server, home } of servers) {
    await server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

const TOKEN = 'made-up-token-1234';
const OFFER = { name: 'Groundwork', path: '/acme/api/deck/do', token: TOKEN, keys: [{ id: 'new', label: 'New item' }, { id: 'clock', label: 'Start or stop the clock' }] };
const stored = (s: WebsiteServer) => path.join(s.home, 'site-keys.json');

/** A runner like the agent's, over the offered keys, that writes down every plan. */
function runnerFor(s: WebsiteServer) {
  const plans: string[] = [];
  const catalog = new AppCatalog(async () => []);
  const ctx = { platform: 'windows', home: s.home, env: {}, hasTool: () => false, terminal: 'default', scratchDir: s.home, newId: () => 'x' };
  const runner = new ActionRunner({ ctx: ctx as never, actions: windowsActions, catalog, executor: { execute: async (plan) => void plans.push(JSON.stringify(plan)) }, runBackground: async () => assert.fail('no command'), log() {}, siteKeys: s.siteKeys });
  return { plans, open: (appId: string) => runner.run({ action: { type: 'launch', appId, appName: 'x' } }) };
}

describe('keys of a website on the phone', () => {
  it('stand first in the list of apps, with the real address of the website', async () => {
    const s = await start();
    const { session } = await s.browser();
    const phone = await s.phone();
    assert.deepEqual((await session.request('deck.offer', OFFER)).result, { kept: true });
    const { apps } = (await phone.request('apps.list', {})).result;
    assert.deepEqual(apps.map((a: { name: string; detail: string; hasIcon: boolean }) => [a.name, a.detail, a.hasIcon]), [['Groundwork: New item', 'groundwork.test', false], ['Groundwork: Start or stop the clock', 'groundwork.test', false]]);
    assert.equal(JSON.stringify(apps).includes(TOKEN), false);
    assert.equal(s.control.view().websites[0]!.phoneKeys, 2);
    assert.equal(JSON.stringify(s.logLines).includes(TOKEN), false);
  });

  it('a press calls that website and nothing else, and opens only its own pages', async () => {
    const s = await start();
    const { session } = await s.browser();
    await session.request('deck.offer', OFFER);
    const { plans, open } = runnerFor(s);
    const [first] = s.siteKeys.entries();
    s.site.answer = () => Response.json({ said: 'The clock runs on\u0000 KIT-1' });
    assert.equal((await open(first!.id)).note, 'The clock runs on KIT-1');
    assert.deepEqual(plans, []);
    assert.equal(s.calls[0]!.url, `${SITE}/acme/api/deck/do`);
    assert.equal(s.calls[0]!.init.redirect, 'error');
    assert.equal((s.calls[0]!.init.headers as Record<string, string>).authorization, `Bearer ${TOKEN}`);
    assert.equal(s.calls[0]!.init.body, '{"key":"new"}');
    s.site.answer = () => Response.json({ open: '/acme/deck/go/new' });
    await open(first!.id);
    assert.equal(plans.length, 1);
    assert.match(plans[0]!, /https:\/\/groundwork\.test\/acme\/deck\/go\/new/);
    for (const evil of ['https://evil.test/', '//evil.test/', '/\\evil.test', '@evil.test', 'javascript:alert(1)', 'file:///c:/windows', '/a b', '/a"&calc', '/a&calc', '/%0a', 7, null, {}, `/${'a'.repeat(600)}`]) {
      s.site.answer = () => Response.json({ open: evil });
      await open(first!.id);
      assert.equal(plans.length, 1, String(evil));
    }
  });

  it('says in plain words when the website says no, is gone or answers nonsense', async () => {
    const s = await start();
    const { session } = await s.browser();
    await session.request('deck.offer', OFFER);
    const { open } = runnerFor(s);
    const id = s.siteKeys.entries()[0]!.id;
    s.site.answer = () => Response.json({ error: { message: 'Open an item first' } }, { status: 409 });
    await assert.rejects(open(id), /^AgentError: Open an item first$/);
    s.site.answer = () => new Response('', { status: 401 });
    await assert.rejects(open(id), /does not know this computer anymore/);
    for (const answer of [() => new Response('<html>'), () => new Response('x'.repeat(50_000)), () => { throw new Error('no network'); }]) {
      s.site.answer = answer as () => Response;
      await assert.rejects(open(id), /groundwork\.test did not answer/);
    }
    await assert.rejects(open('site:made-up'), /not installed/);
  });

  it('refuses offers that are not what they should be', async () => {
    const s = await start();
    const { session } = await s.browser();
    const wrong: unknown[] = [
      { path: '//evil.test/x' }, { path: 'https://evil.test/' }, { path: '/a/../b' }, { path: '/a?b=c' }, { path: '/@evil' }, { path: '' }, { path: 7 },
      { token: 'short' }, { token: `${TOKEN}\r\nx: y` }, { token: 'x'.repeat(400) }, { token: null },
      { name: '' }, { name: '\u0000\u202e' }, { name: 7 },
      { keys: 'all' }, { keys: [{ id: 'a b', label: 'x' }] }, { keys: [{ id: 'a', label: '' }] }, { keys: [null] }, { keys: [{ id: 'a', label: 'x' }, { id: 'a', label: 'y' }] },
      { keys: Array.from({ length: MAX_SITE_KEYS + 1 }, (_, i) => ({ id: `k${i}`, label: 'x' })) },
    ];
    for (const change of wrong) {
      s.advance(5000);
      const reply = await session.request('deck.offer', { ...OFFER, ...(change as object) });
      assert.equal(reply.ok, false, JSON.stringify(change));
    }
    assert.deepEqual(s.siteKeys.entries(), []);
    assert.equal(fs.existsSync(stored(s)), false);
    // A key may carry more than it should: only its name is kept.
    await session.request('deck.offer', { ...OFFER, keys: [{ id: 'new', label: 'New\u202e item', action: { type: 'command', command: 'calc' }, url: 'https://evil.test' }] });
    assert.equal(fs.readFileSync(stored(s), 'utf8').includes('evil'), false);
    assert.equal(s.siteKeys.entries()[0]!.name, 'Groundwork: New item');
  });

  it('only a website offers keys, and only for itself', async () => {
    const s = await start();
    const { session } = await s.browser();
    const other = (await s.browser('https://other.test')).session;
    const phone = await s.phone();
    assert.equal((await phone.request('deck.offer', OFFER)).ok, false);
    await session.request('deck.offer', OFFER);
    // The other one can neither take them away nor change where they go.
    assert.deepEqual((await other.request('deck.offer', { keys: null, origin: SITE, site: SITE })).result, { kept: false });
    await other.request('deck.offer', { ...OFFER, origin: SITE, site: SITE, token: 'the-other-token-1', keys: [{ id: 'new', label: 'Mine' }] });
    assert.deepEqual(s.siteKeys.entries().map((e) => [e.name, e.detail]), [['Groundwork: New item', 'groundwork.test'], ['Groundwork: Start or stop the clock', 'groundwork.test'], ['Groundwork: Mine', 'other.test']]);
    // A website never reads the list, also not its own part of it.
    assert.equal((await session.request('apps.list', {})).ok, false);
  });

  it('keeps the token when only the keys change, and says so when it has none', async () => {
    const s = await start();
    const { session } = await s.browser();
    const { token: _token, ...without } = OFFER;
    assert.deepEqual((await session.request('deck.offer', without)).result, { kept: false });
    await session.request('deck.offer', OFFER);
    assert.deepEqual((await session.request('deck.offer', { ...without, keys: [{ id: 'mine', label: 'My work' }] })).result, { kept: true });
    await runnerFor(s).open(s.siteKeys.entries()[0]!.id);
    assert.equal((s.calls[0]!.init.headers as Record<string, string>).authorization, `Bearer ${TOKEN}`);
  });

  it('are there after a restart, and gone with the website', async () => {
    const s = await start();
    const { session } = await s.browser();
    await session.request('deck.offer', OFFER);
    const again = () => new SiteKeys({ home: s.home, config: s.config, changed() {}, log() {} }).entries().length;
    assert.equal(again(), 2);
    s.control.remove(SITE);
    assert.deepEqual(s.siteKeys.entries(), []);
    assert.equal(fs.existsSync(stored(s)), false);
    assert.equal(again(), 0);
    fs.writeFileSync(stored(s), JSON.stringify({ version: 1, offers: [{ origin: SITE, ...OFFER }, { origin: 'https://never.test', ...OFFER }, null, 7] }));
    assert.equal(again(), 0, 'a website that is not on the list');
    s.control.add(SITE);
    assert.equal(again(), 2);
  });
});

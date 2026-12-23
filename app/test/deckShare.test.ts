import { Platform } from './native';
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { ConnectionManager } from '../src/net/connection';
import { type Share, SHARE_AFTER_MS, sharedPages, startDeckShare } from '../src/net/deckShare';
import { deviceLinkKey } from '../src/net/linkIdentity';
import type { Action } from '../src/protocol';
import { useLive } from '../src/state/live';
import type { Deck, DeckKey } from '../src/state/model';
import { useStore } from '../src/state/store';
import { toBase64Url } from '../src/vault/bytes';
import { waitFor } from './linkServers';
import { type RealWebsiteAgent, startWebsiteAgent } from './realAgent';

// Loopback counts as the local network only in the web build, and this agent is on loopback.
Platform.OS = 'web';

const key = (id: string, label: string, action: Action | null, extra: Partial<DeckKey> = {}): DeckKey => ({ id, label, icon: { kind: 'glyph', name: 'play' }, color: 'mod', action, ...extra });
const link: Action = { type: 'url', url: 'https://example.test' };
const deck = (...pages: Deck['pages']): Deck => ({ pages });

let agent: RealWebsiteAgent | null = null;
const stops: (() => void)[] = [];
after(async () => {
  stops.forEach((stop) => stop());
  await agent?.close();
});

describe('the keys a computer gets for its websites', () => {
  it('leaves out codes, secrets and unfinished keys, and keeps every place', () => {
    const pages = sharedPages(
      deck(
        { id: 'p1', name: 'One', cwd: '~/code', slots: [null, key('a', 'Docs', link), key('b', 'Code', null, { otp: { accountId: 'acc' } }), key('c', 'New', null), key('d', 'Typed', { type: 'text', text: '1', secret: true }), key('e', 'Both', { type: 'macro', steps: [{ action: { type: 'text', text: '1', secret: true }, delayMs: 0 }] }), null] },
        { id: 'p2', name: '2FA', otp: true, slots: [key('f', 'GitHub', null, { otp: { accountId: 'acc' } })] },
      ),
    );
    assert.deepEqual(pages, [{ id: 'p1', name: 'One', cwd: '~/code', slots: [null, { id: 'a', label: 'Docs', icon: { kind: 'glyph', name: 'play' }, color: 'mod', action: link }] }]);
    assert.doesNotMatch(JSON.stringify(pages), /acc|GitHub|secret/);
  });

  it('never sends more than the computer reads', () => {
    const slots = Array.from({ length: 48 }, (_, i) => key(`k${i}`, 'Long', { type: 'command', command: '\u6587'.repeat(400), mode: 'background' }));
    const pages = sharedPages(deck(...Array.from({ length: 100 }, (_, i) => ({ id: `p${i}`, name: `Page ${i}`, slots }))));
    assert.ok(pages.length > 0 && pages.length < 100);
    assert.ok(Buffer.byteLength(JSON.stringify(pages)) < 1024 * 1024);
  });
});

describe('sharing with the real agent', () => {
  it('sends nothing until a website is allowed there, then keeps the keys current, and stops after', async () => {
    agent = await startWebsiteAgent();
    await agent.pair('tablet', await deviceLinkKey());
    useStore.setState({
      computers: [{ agentId: 'agent', name: 'Mac', platform: 'windows', hosts: ['127.0.0.1'], port: agent.port, linkKey: toBase64Url(agent.linkKey), pairedAt: 1 }],
      activeId: 'agent',
      decks: { agent: deck({ id: 'p1', name: 'One', slots: [key('a', 'Docs', link)] }) },
    });
    const manager = new ConnectionManager(async () => [], async () => null);
    const sent: unknown[] = [];
    const share: Share = (pages) => {
      sent.push(pages);
      return (manager.request as unknown as (method: 'deck.share', params: { pages: typeof pages }) => ReturnType<Share>).call(manager, 'deck.share', { pages });
    };
    stops.push(startDeckShare(share), manager.init());
    await waitFor('the question', () => sent.length === 1);
    await waitFor('online', () => useLive.getState().status === 'online');
    useStore.getState().setDeck('agent', deck({ id: 'p1', name: 'One', slots: [key('a', 'Docs', link), key('b', 'Second', link)] }));
    await new Promise((resolve) => setTimeout(resolve, SHARE_AFTER_MS + 300));
    assert.deepEqual(sent, [null], 'no key left the device');

    agent.addWebsite('https://groundwork.test');
    await waitFor('the keys', () => sent.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(await agent.shown(), [{ name: 'One', keys: ['Docs', 'Second'] }]);

    useStore.getState().setDeck('agent', deck({ id: 'p1', name: 'Renamed', slots: [key('a', 'Docs', link)] }));
    await waitFor('the change', () => sent.length === 3);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(await agent.shown(), [{ name: 'Renamed', keys: ['Docs'] }]);

    agent.removeWebsite('https://groundwork.test');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(await agent.shown(), []);
    const before = sent.length;
    useStore.getState().setDeck('agent', deck({ id: 'p1', name: 'Later', slots: [key('a', 'Docs', link)] }));
    await new Promise((resolve) => setTimeout(resolve, SHARE_AFTER_MS + 300));
    assert.ok(sent.slice(before).length === 0, 'nothing more is sent');
  });
});

/** This app at an agent of 0.4.3 and 0.5.0: it pairs, works, and asks for nothing such an agent does not know. */
import { Platform } from './native';
import assert from 'node:assert/strict';
import { after, it } from 'node:test';
import { pairWithPin, pairWithQr } from '../src/net/client';
import { ConnectionManager } from '../src/net/connection';
import { SHARE_AFTER_MS, sharedPages, startDeckShare } from '../src/net/deckShare';
import { deviceLinkKey } from '../src/net/linkIdentity';
import { ENV_FEATURE, FILE_TRANSFER_FEATURE, PROTOCOL_VERSION, type AgentFeature, type Method } from '../src/protocol';
import { useLive } from '../src/state/live';
import { useStore } from '../src/state/store';
import { toBase64Url } from '../src/vault/bytes';
import { agentServer, newLinkKey, type TestServer, waitFor } from './linkServers';

// Loopback counts as the local network only in the web build, and these agents are on loopback.
Platform.OS = 'web';

const AGENTS: { version: string; features: AgentFeature[] }[] = [
  { version: '0.4.3', features: [ENV_FEATURE] },
  { version: '0.5.0', features: [ENV_FEATURE, FILE_TRANSFER_FEATURE] },
];
/** What such an agent answers, as its server.ts did; anything else is an unknown method to it. */
const ANSWERS: Partial<Record<Method, object>> = {
  ping: { time: 1 },
  'apps.list': { apps: [{ id: 'editor', name: 'Editor', hasIcon: false }] },
  'apps.icons': { icons: {} },
  'focus.get': { supported: false, appId: null, name: '' },
  run: { durationMs: 3 },
  'vault.list': { vaults: [], teamFolder: null },
};

const stops: (() => void | Promise<void>)[] = [];
after(async () => {
  for (const stop of stops) await stop();
});

for (const { version, features } of AGENTS) {
  it(`pairs with an agent of ${version} and works there`, async () => {
    const asked: string[] = [];
    const key = newLinkKey();
    const agentId = `agent${version.replaceAll('.', '')}`;
    const server: TestServer = await agentServer('127.0.0.1', 0, {
      key,
      info: { agentId, name: 'Mac', platform: 'macos', version, protocol: PROTOCOL_VERSION, features },
      pin: '123456',
      answerRequest: ({ id, method }, reply) => {
        asked.push(method);
        const result = ANSWERS[method as Method];
        reply(JSON.stringify(result ? { id, ok: true, result } : { id, ok: false, error: { code: 'bad_request', message: `Unknown method "${method}".` } }));
      },
    });
    stops.push(() => server.close());
    const device = await deviceLinkKey();
    const request = { deviceId: 'phone', deviceName: 'Pixel 8', form: 'phone' as const };
    const byQr = await pairWithQr(['127.0.0.1'], server.port, key.public, 'the-secret-of-the-code', device, request);
    assert.deepEqual([byQr.agent.version, byQr.agent.features], [version, features]);
    const byPin = await pairWithPin(['127.0.0.1'], server.port, '123456', device, request);
    assert.deepEqual(byPin.agentKey, key.public);

    const slot = { id: 'a', label: 'Docs', icon: { kind: 'glyph' as const, name: 'play' as const }, color: 'mod' as const, action: { type: 'url' as const, url: 'https://example.test' } };
    const deck = (name: string) => ({ pages: [{ id: 'p1', name, slots: [slot] }] });
    assert.equal(sharedPages(deck('One')).length, 1, 'there is a key it could share');
    useStore.setState({
      computers: [{ agentId, name: 'Mac', platform: 'macos', hosts: ['127.0.0.1'], port: server.port, linkKey: toBase64Url(key.public), pairedAt: 1 }],
      activeId: agentId,
      decks: { [agentId]: deck('One') },
    });
    const manager = new ConnectionManager(async () => [], async () => null);
    const stopManager = manager.init();
    const stopShare = startDeckShare((pages) => (manager.request as unknown as (method: string, params: object) => Promise<{ wanted: boolean }>).call(manager, 'deck.share', { pages }));
    try {
      await waitFor('online', () => useLive.getState().status === 'online' && useLive.getState().agent?.agentId === agentId);
      assert.deepEqual(await manager.request('run', { action: slot.action }), { durationMs: 3 });
      useStore.getState().setDeck(agentId, deck('Renamed'));
      await new Promise((resolve) => setTimeout(resolve, SHARE_AFTER_MS + 300));
      assert.equal(useLive.getState().status, 'online');
      assert.deepEqual(asked.filter((method) => !(method in ANSWERS)), [], 'nothing such an agent does not know');
    } finally {
      stopShare();
      stopManager();
    }
  });
}

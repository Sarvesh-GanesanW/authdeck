// The computer deck pairs with the real agent (in process, on a free loopback port) over the web
// build's WebSocket, with its link key sealed by the bridge, and the agent lists it as
// "<computer> (computer deck)", a computer.
import { Platform } from '../native';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { DECK_BRIDGE_GLOBAL } from '../../src/platform/deckBridge';
import { FakeDeckBridge } from './fakeBridge';

const bridge = new FakeDeckBridge();
Platform.OS = 'web';
(globalThis as Record<string, unknown>)[DECK_BRIDGE_GLOBAL] = bridge;

/* eslint-disable @typescript-eslint/no-require-imports */
const { pairByPin } = require('../../src/screens/pair/pairing') as typeof import('../../src/screens/pair/pairing');
const { startTestServer, TEST_PIN } = require('../../../agent/test/helpers/server') as {
  TEST_PIN: string;
  startTestServer: (deps: object) => Promise<{ port: number; server: { close(): Promise<void> }; config: () => { devices: { deviceId: string; deviceName: string; form?: string }[] } }>;
};
/* eslint-enable @typescript-eslint/no-require-imports */

let agent: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  agent = await startTestServer({});
});
after(async () => {
  await agent.server.close();
  delete (globalThis as Record<string, unknown>)[DECK_BRIDGE_GLOBAL];
});

describe('pairing from the computer deck', () => {
  it('the agent lists the deck by the computer’s name, as a computer', async () => {
    const target = { name: 'Mac', platform: null, hosts: ['127.0.0.1'], port: agent.port, agentId: null, startedFrom: 'qr' as const };
    const paired = await pairByPin(target, TEST_PIN);
    assert.equal(paired.agent.agentId, 'agent');
    const listed = agent.config().devices;
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.deviceName, 'Studio Mac (computer deck)');
    assert.equal(listed[0]!.form, 'computer');
    assert.ok(bridge.secretValues.has('authdeck_link_v1'), 'the link key the agent now knows is sealed by the bridge');
  });
});

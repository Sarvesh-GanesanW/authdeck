// The computer deck after this computer unpaired it: it never pairs again by itself, Pair again
// pairs only when the person confirms AuthDeck Agent's dialog, and each pairing uses a new link
// key, so the key it had before (or a copy of it) no longer opens a session with the agent.
import { Platform } from '../native';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { DECK_BRIDGE_GLOBAL } from '../../src/platform/deckBridge';
import { FakeDeckBridge } from './fakeBridge';

const bridge = new FakeDeckBridge();
Platform.OS = 'web';
(globalThis as Record<string, unknown>)[DECK_BRIDGE_GLOBAL] = bridge;

/* eslint-disable @typescript-eslint/no-require-imports */
const { pairByLink, pairByPin } = require('../../src/screens/pair/pairing') as typeof import('../../src/screens/pair/pairing');
const { renewDeviceLinkKey } = require('../../src/net/linkIdentity') as typeof import('../../src/net/linkIdentity');
const { DeckPairingFlow } = require('../../src/screens/computerDeck/deckPairingFlow') as typeof import('../../src/screens/computerDeck/deckPairingFlow');
const { openSession } = require('../../src/net/client') as typeof import('../../src/net/client');
const { linkKeyFromSecret } = require('../../src/link/keys') as typeof import('../../src/link/keys');
const { fromBase64Url, toBase64Url } = require('../../src/vault/bytes') as typeof import('../../src/vault/bytes');
const { startTestServer } = require('../../../agent/test/helpers/server') as typeof import('../../../agent/test/helpers/server');
/* eslint-enable @typescript-eslint/no-require-imports */

type Stage = import('../../src/screens/computerDeck/deckPairingFlow').DeckPairingStage;

let agent: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  agent = await startTestServer({});
});
after(async () => {
  await agent.server.close();
  delete (globalThis as Record<string, unknown>)[DECK_BRIDGE_GLOBAL];
});

/** What the main process hands over once armed: the agent's current QR link and PIN. */
function armTicket(): void {
  bridge.ticket = {
    pairUrl: `authdeck://pair?v=2&n=Mac&p=${agent.port}&h=127.0.0.1&k=${toBase64Url(agent.linkKey.public)}&s=${agent.config().pairSecret}`,
    pin: '000000',
    closesAt: Date.now() + 60_000,
  };
}

const deckDevice = () => {
  const devices = agent.config().devices;
  assert.equal(devices.length, 1, 'the deck is listed once');
  return devices[0]!;
};

const storedLinkKey = () => linkKeyFromSecret(fromBase64Url(bridge.secretValues.get('authdeck_link_v1')!, 'link key'));

// The real pairing and key steps; saving the computer (and so connecting to it) is left out.
const steps = { byLink: pairByLink, byPin: pairByPin, renewKey: renewDeviceLinkKey, save: () => 'Mac' };

function flowFor(wasUnpaired: boolean): { flow: InstanceType<typeof DeckPairingFlow>; stages: Stage[] } {
  const stages: Stage[] = [];
  return { flow: new DeckPairingFlow(bridge, wasUnpaired, (stage) => stages.push(stage), steps), stages };
}

describe('the computer deck pairing again after an unpairing', () => {
  it('pairs on first use once the person opened the deck', async () => {
    armTicket();
    bridge.armed = true;
    const { flow, stages } = flowFor(false);
    await flow.start();
    assert.equal(stages.at(-1)?.kind, 'paired');
    assert.equal(deckDevice().form, 'computer');
  });

  it('never asks for a ticket by itself after the agent refused it as unpaired', async () => {
    // Even with a ticket armed (say, a stale Open Deck), the unpaired view waits for the person.
    armTicket();
    bridge.armed = true;
    const keyBefore = bridge.secretValues.get('authdeck_link_v1');
    const { flow } = flowFor(true);
    await flow.start();
    assert.deepEqual(flow.current, { kind: 'unpaired', asking: false });
    assert.equal(bridge.armed, true, 'no ticket was taken');
    assert.equal(bridge.pairAgainCalls, 0);
    assert.equal(bridge.secretValues.get('authdeck_link_v1'), keyBefore);
    bridge.armed = false;
  });

  it('pairs again only when the person confirms, and stays put when they cancel', async () => {
    const { flow } = flowFor(true);
    bridge.pairAgainAnswers = [false];
    const doneBefore = bridge.pairingDoneCalls;
    await flow.pairAgain();
    assert.deepEqual(flow.current, { kind: 'unpaired', asking: false });
    assert.equal(bridge.pairingDoneCalls, doneBefore, 'no pairing was tried');
  });

  it('pairs again with a new link key, so the old one no longer opens a session', async () => {
    const oldKey = storedLinkKey();
    const agentKeyBefore = deckDevice().linkKey;
    armTicket();
    bridge.pairAgainAnswers = [true];
    const { flow } = flowFor(true);
    await flow.pairAgain();
    assert.equal(flow.current.kind, 'paired');
    const newKey = storedLinkKey();
    assert.notDeepEqual(newKey.public, oldKey.public, 'the deck made a new link key');
    assert.notEqual(deckDevice().linkKey, agentKeyBefore, 'the agent knows the deck by the new key');
    const fresh = await openSession('127.0.0.1', agent.port, newKey, agent.linkKey.public);
    fresh.session.close();
    await assert.rejects(openSession('127.0.0.1', agent.port, oldKey, agent.linkKey.public), 'the old key is refused');
  });

  it('asks again on Try again after an unpairing, since a ticket is single use', async () => {
    bridge.pairAgainAnswers = [true];
    bridge.ticket = null;
    const { flow } = flowFor(true);
    const callsBefore = bridge.pairAgainCalls;
    await flow.tryAgain();
    assert.equal(bridge.pairAgainCalls, callsBefore + 1);
    assert.equal(flow.current.kind, 'failed');
  });
});

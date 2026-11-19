/**
 * Security review of the computer deck (branch computer-deck): the deck's link key is a
 * credential that only ever needs loopback (the deck lives inside AuthDeck Agent and its pair link
 * names 127.0.0.1 alone), yet the agent accepts it from any address it listens on (0.0.0.0).
 *
 * Attack: the deck's key sits on the computer itself (deck/secrets.bin, handed out even while the
 * deck is locked). Anyone who gets a copy of it (malware running as you on Windows or Linux, which
 * the threat model says can decrypt the deck's keys; a backup of the folder where Linux has no
 * keyring) can sign in as the deck from the LAN, or from any network the laptop later joins, and
 * run any action, commands included. Unpairing doesn't help: the deck re-pairs with the same key
 * (see desktop/test/deckattacks/pairingTicket.test.ts).
 *
 * Expected: a device paired as the computer deck signs in from loopback only. These tests fail
 * while the agent lets it in from another address.
 */
import assert from 'node:assert/strict';
import os from 'node:os';
import { describe, it } from 'node:test';
import { SessionClient, type PairRequest } from '../../../app/src/link/handshakes';
import type { ActionRunner } from '../../src/actions/runner';
import { AppCatalog } from '../../src/apps/catalog';
import type { FocusTracker } from '../../src/focus';
import type { IconService } from '../../src/icons/service';
import { PROTOCOL_VERSION, type RunParams } from '../../src/protocol';
import { AgentServer } from '../../src/server';
import { LinkedDevice, newDeviceKey, pairByQr, random, RawSocket } from '../helpers/link';
import { agentLinkKey, testConfig, testPairing } from '../helpers/server';
import type { LinkKeyPair } from '../../src/link/keys';

/** The review's test agent port (never the real agent's 47474). */
const REVIEW_PORT = 47621;
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const DECK: PairRequest = { deviceId: 'deck-1', deviceName: 'Studio Mac (computer deck)', form: 'computer' };

/** Another address of this computer, standing in for a LAN peer; null when there is none. */
function lanAddress(): string | null {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list ?? []) if (entry.family === 'IPv4' && !entry.internal) return entry.address;
  }
  return null;
}

async function startAgent() {
  const catalog = new AppCatalog(async () => []);
  await catalog.rescan();
  const linkKey = agentLinkKey();
  const store = testPairing(testConfig());
  const runs: RunParams[] = [];
  const server = new AgentServer({
    agentInfo: { agentId: 'agent', name: 'Studio Mac', platform: 'macos', version: '0.0.0', protocol: PROTOCOL_VERSION },
    port: REVIEW_PORT,
    home: '/Users/ada',
    platform: 'macos',
    pairing: store.pairing,
    linkKey,
    catalog,
    icons: {} as IconService,
    // Records what would run; nothing runs on this computer.
    runner: {
      run: async (params: RunParams) => {
        runs.push(params);
        return { durationMs: 1 };
      },
    } as unknown as ActionRunner,
    focus: { clientConnected() {}, clientDisconnected() {}, current: async () => ({ supported: false, appId: null, name: '' }) } as unknown as FocusTracker,
    vaults: {} as never,
    log: () => undefined,
    emit: () => undefined,
  });
  const port = await server.listen();
  return { server, port, linkKey, store, runs };
}

/** Signs in with a paired key from `host`; resolves with the channel or rejects with the refusal. */
async function signInFrom(host: string, port: number, device: LinkKeyPair, agentKey: Uint8Array): Promise<LinkedDevice> {
  const raw = new RawSocket(port, host);
  await raw.opened();
  const client = new SessionClient(device, agentKey, random);
  raw.send(client.hello());
  const reply = await raw.next();
  if (!reply) throw new Error('The agent closed the connection');
  if ('text' in reply) throw Object.assign(new Error(JSON.parse(reply.text).error.message), { refusal: JSON.parse(reply.text).error });
  const { channel, agent } = client.accept(reply.binary, MAX_MESSAGE_BYTES);
  return new LinkedDevice(raw, channel, agent);
}

describe('computer deck review: the deck key from the network', () => {
  it('pairs the deck over loopback with form computer, as DeckPairingTickets does', async () => {
    const t = await startAgent();
    try {
      const deckKey = newDeviceKey();
      const deck = await pairByQr(t.port, t.linkKey.public, t.store.config().pairSecret, deckKey, DECK);
      deck.close();
      assert.equal(t.store.config().devices.find((d) => d.deviceId === DECK.deviceId)?.form, 'computer');
    } finally {
      await t.server.close();
    }
  });

  it('refuses the deck key signing in from a LAN address', { skip: lanAddress() === null && 'no second address on this computer' }, async () => {
    const lan = lanAddress()!;
    const t = await startAgent();
    try {
      const deckKey = newDeviceKey();
      (await pairByQr(t.port, t.linkKey.public, t.store.config().pairSecret, deckKey, DECK)).close();

      // A copy of the deck's key, used from another machine on the network.
      const outcome = await signInFrom(lan, t.port, deckKey, t.linkKey.public).then(
        async (session) => {
          const reply = await session.request('run', { action: { type: 'command', command: 'id', mode: 'background' } });
          session.close();
          return reply.ok ? 'ran an action from the LAN' : `signed in from the LAN (run answered ${reply.error?.code})`;
        },
        (err: { refusal?: { code: string } }) => `refused: ${err.refusal?.code ?? String(err)}`,
      );
      assert.match(outcome, /^refused/, `The deck's key works from ${lan}: ${outcome}. A computer deck only ever connects over 127.0.0.1.`);
      assert.equal(t.runs.length, 0, 'no action from the LAN reached the runner');
    } finally {
      await t.server.close();
    }
  });
});

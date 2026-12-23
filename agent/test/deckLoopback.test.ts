/**
 * The computer deck signs in and pairs over loopback only; phones and tablets are unaffected.
 * (The attack itself is in deckattacks/deckLinkFromLan.test.ts.)
 */
import assert from 'node:assert/strict';
import os from 'node:os';
import { describe, it } from 'node:test';
import { SessionClient, type PairRequest } from '../../app/src/link/handshakes';
import type { ActionRunner } from '../src/actions/runner';
import { AppCatalog } from '../src/apps/catalog';
import type { FocusTracker } from '../src/focus';
import type { IconService } from '../src/icons/service';
import type { LinkKeyPair } from '../src/link/keys';
import { PROTOCOL_VERSION } from '../src/protocol';
import { AgentServer, isLoopbackAddress } from '../src/server';
import { LinkedDevice, newDeviceKey, pairByPin, pairByQr, random, RawSocket } from './helpers/link';
import { agentLinkKey, testConfig, testPairing } from './helpers/server';

const TEST_PORT = 47630;
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const DECK: PairRequest = { deviceId: 'deck-1', deviceName: 'Studio Mac (computer deck)', form: 'computer' };
const PHONE: PairRequest = { deviceId: 'phone-1', deviceName: 'Ada phone', form: 'phone' };

function lanAddress(): string | null {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list ?? []) if (entry.family === 'IPv4' && !entry.internal) return entry.address;
  }
  return null;
}
const NO_LAN = lanAddress() === null && 'no second address on this computer';

async function startAgent() {
  const catalog = new AppCatalog(async () => []);
  await catalog.rescan();
  const linkKey = agentLinkKey();
  const store = testPairing(testConfig());
  const logs: string[] = [];
  const server = new AgentServer({
    agentInfo: { agentId: 'agent', name: 'Studio Mac', platform: 'macos', version: '0.0.0', protocol: PROTOCOL_VERSION },
    port: TEST_PORT,
    home: '/Users/ada',
    platform: 'macos',
    pairing: store.pairing,
    linkKey,
    catalog,
    icons: {} as IconService,
    runner: { run: async () => ({ durationMs: 1 }) } as unknown as ActionRunner,
    focus: { clientConnected() {}, clientDisconnected() {}, current: async () => ({ supported: false, appId: null, name: '' }) } as unknown as FocusTracker,
    vaults: {} as never,
    log: (line: string) => void logs.push(line),
    emit: () => undefined,
  });
  const port = await server.listen();
  return { server, port, linkKey, store, logs };
}

/** Opens a session from `host`: a paired key signing in, or QR pairing when `pair` is given. */
async function sessionFrom(host: string, port: number, device: LinkKeyPair, agentKey: Uint8Array, pair?: PairRequest & { secret: string }): Promise<LinkedDevice> {
  const raw = new RawSocket(port, host);
  await raw.opened();
  const client = new SessionClient(device, agentKey, random, pair);
  raw.send(client.hello());
  const reply = await raw.next();
  if (!reply) throw new Error('The agent closed the connection');
  if ('text' in reply) throw Object.assign(new Error(JSON.parse(reply.text).error.message), { refusal: JSON.parse(reply.text).error });
  const { channel, agent } = client.accept(reply.binary, MAX_MESSAGE_BYTES);
  const linked = new LinkedDevice(raw, channel, agent);
  await linked.request('ping', {});
  return linked;
}

/** The refusal's code, sent in clear before the link is up or inside the link (LinkRefusal) after. */
const refusalCode = (err: { refusal?: { code: string }; error?: { code: string } }) => err.refusal?.code ?? err.error?.code ?? String(err);

describe('the computer deck connects from loopback only', () => {
  it('counts 127.0.0.0/8, ::1 and mapped 127.x as loopback, and nothing else', () => {
    for (const address of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopbackAddress(address), true, address);
    for (const address of ['', '192.168.1.5', '::ffff:192.168.1.5', '10.0.0.1', 'fe80::1', '::', '0.0.0.0', '127.0.0.1.evil', '1127.0.0.1']) {
      assert.equal(isLoopbackAddress(address), false, address);
    }
  });

  it('refuses QR pairing that claims form computer from the network, and logs it without the secret', { skip: NO_LAN }, async () => {
    const t = await startAgent();
    try {
      const secret = t.store.config().pairSecret;
      const outcome = await sessionFrom(lanAddress()!, t.port, newDeviceKey(), t.linkKey.public, { ...DECK, secret }).then(
        (linked) => {
          linked.close();
          return 'paired';
        },
        refusalCode,
      );
      assert.equal(outcome, 'unauthorized');
      assert.equal(t.store.config().devices.length, 0);
      const line = t.logs.find((l) => l.includes('refused a computer deck pairing'));
      assert.ok(line, 'the refusal is logged');
      assert.ok(!line.includes(secret), 'without the pair secret');
    } finally {
      await t.server.close();
    }
  });

  it('refuses PIN pairing that claims form computer from the network', { skip: NO_LAN }, async () => {
    const t = await startAgent();
    try {
      const pin = t.store.config().pin;
      const outcome = await pairByPin(t.port, pin, newDeviceKey(), DECK, { host: lanAddress()! }).then(
        (paired) => {
          paired.raw.close();
          return 'paired';
        },
        refusalCode,
      );
      assert.equal(outcome, 'unauthorized');
      assert.equal(t.store.config().devices.length, 0);
    } finally {
      await t.server.close();
    }
  });

  it('still lets a phone pair and sign in from the network', { skip: NO_LAN }, async () => {
    const t = await startAgent();
    try {
      const key = newDeviceKey();
      const lan = lanAddress()!;
      (await sessionFrom(lan, t.port, key, t.linkKey.public, { ...PHONE, secret: t.store.config().pairSecret })).close();
      (await sessionFrom(lan, t.port, key, t.linkKey.public)).close();
    } finally {
      await t.server.close();
    }
  });

  it('lets the deck sign in again over loopback', async () => {
    const t = await startAgent();
    try {
      const key = newDeviceKey();
      (await pairByQr(t.port, t.linkKey.public, t.store.config().pairSecret, key, DECK)).close();
      (await sessionFrom('127.0.0.1', t.port, key, t.linkKey.public)).close();
    } finally {
      await t.server.close();
    }
  });
});

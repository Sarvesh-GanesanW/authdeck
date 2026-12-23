/** A browser's key that no script can read, against the agent's real handshakes. */
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { after, describe, it } from 'node:test';
import { BrowserKey, NoBrowserKey, makeBrowserKeyPair, type SubtleX25519 } from '../../app/src/link/browserKey';
import { SITE, startWebsiteServer, type WebsiteServer } from './helpers/websites';
import { PinPairingClient, SessionClient } from '../../app/src/link/handshakes';
import { generateLinkKey } from '../src/link/keys';
import { RawSocket, random } from './helpers/link';

type Key = webcrypto.CryptoKey;
const subtle = webcrypto.subtle as unknown as SubtleX25519<Key>;
let s: WebsiteServer;
after(() => s?.server.close());
const MAX = 1024 * 1024;

describe('the key of a browser', () => {
  it('can not be read, only used', async () => {
    const pair = await makeBrowserKeyPair(subtle);
    for (const format of ['raw', 'pkcs8', 'jwk'] as const) await assert.rejects(webcrypto.subtle.exportKey(format, pair.privateKey), Error, format);
    const key = await BrowserKey.open(subtle, pair);
    const other = generateLinkKey(random);
    assert.throws(() => key.sharedWith(other.public), /not prepared/);
    await key.prepare(other.public);
    assert.equal(key.sharedWith(other.public).length, 32);
    await assert.rejects(key.prepare(new Uint8Array(32)), /not usable/);
    assert.equal(JSON.stringify(key).includes('"d"'), false);
  });

  it('is refused where the browser can not keep it safely', async () => {
    const without = { ...subtle, generateKey: async () => Promise.reject(new Error('NotSupportedError')) } as never;
    await assert.rejects(makeBrowserKeyPair(without), NoBrowserKey);
    const readable = { generateKey: async () => webcrypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']) } as never;
    await assert.rejects(makeBrowserKeyPair(readable), NoBrowserKey);
  });

  it('pairs by PIN and signs in with the agent as it is', async () => {
    s = await startWebsiteServer();
    s.control.add(SITE);
    const { pin } = s.control.showPin(SITE);
    const pair = await makeBrowserKeyPair(subtle);
    const ws = { origin: SITE };

    const first = await BrowserKey.open(subtle, pair);
    const pairing = new RawSocket(s.port, '127.0.0.1', ws);
    await pairing.opened();
    const client = new PinPairingClient(first, pin, { deviceId: 'website', deviceName: 'x', scope: 'press' }, random);
    pairing.send(client.start());
    pairing.send(client.hello(await pairing.nextBinary()));
    const accept = await pairing.nextBinary();
    await first.prepareFor(accept);
    pairing.send(client.finish(accept, MAX));
    const { agentKey } = client.confirm(await pairing.nextBinary());
    pairing.close();
    assert.deepEqual(agentKey, s.linkKey.public);

    const again = await BrowserKey.open(subtle, pair);
    await again.prepare(agentKey);
    const raw = new RawSocket(s.port, '127.0.0.1', ws);
    await raw.opened();
    const session = new SessionClient(again, agentKey, random);
    raw.send(session.hello());
    const answer = await raw.nextBinary();
    await again.prepareFor(answer);
    const { channel } = session.accept(answer, MAX);
    channel.seal(JSON.stringify({ id: '1', method: 'deck.list', params: {} })).forEach((frame) => raw.send(frame));
    assert.deepEqual(JSON.parse(channel.open(await raw.nextBinary())!), { id: '1', ok: true, result: { pages: [] } });
    raw.close();
  });
});

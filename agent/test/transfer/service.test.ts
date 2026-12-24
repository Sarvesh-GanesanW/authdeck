/**
 * File transfer through the agent's link server and its transfer port: the file.* link methods
 * from a paired device (over the app's own link code), the HTTPS routes, and the rules around
 * them (space, lifetimes, unpairing, limits, logs). A fake clock moves time.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { once } from 'node:events';
import https from 'node:https';
import tls from 'node:tls';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { ActionRunner } from '../../src/actions/runner';
import { AppCatalog } from '../../src/apps/catalog';
import type { AgentEvent } from '../../src/events';
import type { FocusTracker } from '../../src/focus';
import type { IconService } from '../../src/icons/service';
import { PROTOCOL_VERSION } from '../../src/protocol';
import { AgentServer } from '../../src/server';
import { CERT_FILE } from '../../src/transfer/cert';
import { MAX_SOCKETS_PER_DEVICE } from '../../src/transfer/connections';
import { FileTransfers, UNSTARTED_TTL_MS } from '../../src/transfer/service';
import { TOKEN_IDLE_MS } from '../../src/transfer/tokens';
import type { VaultStore } from '../../src/vaultStore';
import { connectDevice, newDeviceKey, pairByQr, type LinkedDevice } from '../helpers/link';
import { agentLinkKey, testConfig, testPairing } from '../helpers/server';
import { plantFileLink } from '../helpers/disk';
import { TEST_PORTS, tempDir } from './helpers';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

interface Harness {
  files: FileTransfers;
  server: AgentServer;
  home: string;
  receiveDir: string;
  events: AgentEvent[];
  logs: string[];
  marked: string[];
  advance: (ms: number) => void;
  pair: (deviceId: string) => Promise<LinkedDevice>;
  reconnect: (deviceId: string) => Promise<LinkedDevice>;
  unpair: (deviceId: string) => void;
  restartFiles: () => Promise<void>;
  stop: () => Promise<void>;
}

let running: Harness | null = null;
afterEach(async () => {
  await running?.stop();
  running = null;
});

async function start(options: { freeBytes?: (folder: string) => Promise<number> } = {}): Promise<Harness> {
  let now = 1_700_000_000_000;
  const home = tempDir();
  const receiveDir = path.join(tempDir(), 'Received');
  const events: AgentEvent[] = [];
  const logs: string[] = [];
  const marked: string[] = [];
  const store = testPairing(testConfig());
  const linkKey = agentLinkKey();
  const catalog = new AppCatalog(async () => []);
  await catalog.rescan();
  const filesDeps = {
    home,
    port: TEST_PORTS.serviceTransfer,
    host: '127.0.0.1',
    receiveDir: () => receiveDir,
    isPaired: (deviceId: string) => store.config().devices.some((d) => d.deviceId === deviceId),
    deviceName: (deviceId: string) => deviceId,
    platform: 'macos' as const,
    log: (line: string) => logs.push(line),
    emit: (event: AgentEvent) => events.push(event),
    now: () => now,
    markReceived: async (file: string) => void marked.push(file),
    freeBytes: options.freeBytes,
  };
  let files = await FileTransfers.start(filesDeps);
  // The server binds its link to `files` once; a restart swaps the transfers behind this proxy.
  const filesProxy = {
    bind: (port: Parameters<FileTransfers['bind']>[0]) => {
      linkPort = port;
      files.bind(port);
    },
    handleLink: (deviceId: string, method: string, params: Record<string, unknown>) => files.handleLink(deviceId, method, params),
    deviceSignedIn: (deviceId: string) => files.deviceSignedIn(deviceId),
    deviceUnpaired: (deviceId: string) => files.deviceUnpaired(deviceId),
  };
  let linkPort: Parameters<FileTransfers['bind']>[0] | null = null;
  const server = new AgentServer({
    agentInfo: { agentId: 'agent', name: 'Mac', platform: 'macos', version: '0.0.0', protocol: PROTOCOL_VERSION },
    port: TEST_PORTS.serviceLink,
    home: '/Users/ada',
    platform: 'macos',
    pairing: store.pairing,
    linkKey,
    catalog,
    icons: {} as IconService,
    runner: {} as ActionRunner,
    focus: { clientConnected() {}, clientDisconnected() {}, current: async () => ({ supported: false, appId: null, name: '' }) } as unknown as FocusTracker,
    vaults: {} as VaultStore,
    log: (line) => logs.push(line),
    emit: (event) => events.push(event),
    files: filesProxy,
  });
  await server.listen();
  const keys = new Map<string, ReturnType<typeof newDeviceKey>>();
  const harness: Harness = {
    get files() {
      return files;
    },
    server,
    home,
    receiveDir,
    events,
    logs,
    marked,
    advance: (ms) => (now += ms),
    pair: (deviceId) => {
      const key = newDeviceKey();
      keys.set(deviceId, key);
      return pairByQr(TEST_PORTS.serviceLink, linkKey.public, store.config().pairSecret, key, { deviceId, deviceName: deviceId });
    },
    reconnect: (deviceId) => connectDevice(TEST_PORTS.serviceLink, keys.get(deviceId)!, linkKey.public),
    unpair: (deviceId) => {
      server.disconnectDevice(deviceId);
      store.pairing.revoke(deviceId);
      files.deviceUnpaired(deviceId);
    },
    restartFiles: async () => {
      await files.stop();
      files = await FileTransfers.start(filesDeps);
      if (linkPort) files.bind(linkPort);
    },
    stop: async () => {
      await files.stop();
      await server.close();
    },
  } as Harness;
  running = harness;
  return harness;
}

interface HttpReply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  json: any;
  bytes: Buffer;
}

/** One HTTPS request to the transfer port, trusting only the agent's certificate. */
function call(h: Harness, method: string, urlPath: string, token: string | null, body?: Buffer, extra: { agent?: https.Agent; headers?: Record<string, string> } = {}): Promise<HttpReply> {
  const ca = fs.readFileSync(path.join(h.home, CERT_FILE));
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: '127.0.0.1',
        port: TEST_PORTS.serviceTransfer,
        method,
        path: urlPath,
        ca,
        checkServerIdentity: () => undefined,
        agent: extra.agent ?? false,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-length': String(body.length) } : {}), ...extra.headers },
      },
      (response) => {
        const pieces: Buffer[] = [];
        response.on('data', (piece: Buffer) => pieces.push(piece));
        response.on('end', () => {
          const bytes = Buffer.concat(pieces);
          let json: unknown = null;
          if (String(response.headers['content-type']).startsWith('application/json')) json = JSON.parse(bytes.toString('utf8'));
          resolve({ status: response.statusCode ?? 0, headers: response.headers, json, bytes });
        });
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

const sha = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');

async function sendFile(h: Harness, offer: any, content: Buffer): Promise<HttpReply> {
  const hashes: string[] = [];
  for (let index = 0; index * offer.chunkSize < content.length; index++) {
    const chunk = content.subarray(index * offer.chunkSize, (index + 1) * offer.chunkSize);
    const put = await call(h, 'PUT', `/ft/v1/transfers/${offer.transferId}/chunks/${index}`, offer.token, chunk);
    assert.equal(put.status, 200, JSON.stringify(put.json));
    assert.equal(put.json.sha256, sha(chunk));
    hashes.push(put.json.sha256);
  }
  return call(h, 'POST', `/ft/v1/transfers/${offer.transferId}/finish`, offer.token, Buffer.from(JSON.stringify({ sha256: hashes })));
}

/** The .part files once at most `count` are left: a busy computer takes its time to delete the others. */
async function partsOnceOnly(count: number, receiveDir: string): Promise<string[]> {
  const parts = () => fs.readdirSync(path.join(receiveDir, '.authdeck-partial'));
  for (let waited = 0; waited < 5000 && parts().length > count; waited += 10) await new Promise((resolve) => setTimeout(resolve, 10));
  await new Promise((resolve) => setTimeout(resolve, 50)); // what must stay gets the time to vanish
  return parts();
}

describe('file.offer and the upload routes', () => {
  it('a phone sends a file: sanitized name, pinned port, chunks, finish, quarantine mark, progress and the end event', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const content = crypto.randomBytes(2 * MIB + 123);
    const reply = await phone.request('file.offer', { name: '../evil/Report.pdf', size: content.length, chunkSize: MIB });
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    const offer = reply.result;
    assert.match(offer.transferId, /^[0-9a-f]{32}$/);
    assert.match(offer.token, /^ft1_[A-Za-z0-9_-]{43}$/);
    assert.equal(offer.port, TEST_PORTS.serviceTransfer);
    assert.equal(offer.spkiSha256, h.files.endpoint.spkiSha256);
    const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(h.home, CERT_FILE)));
    assert.equal(offer.spkiSha256, crypto.createHash('sha256').update(certificate.publicKey.export({ type: 'spki', format: 'der' })).digest('hex'));
    assert.deepEqual([offer.name, offer.size, offer.chunkSize], ['_evil_Report.pdf', content.length, MIB]);
    const status = await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, offer.token);
    assert.deepEqual(status.json, { id: offer.transferId, direction: 'upload', name: '_evil_Report.pdf', size: content.length, chunkSize: MIB, chunkCount: 3, chunks: [] });
    const finish = await sendFile(h, offer, content);
    assert.deepEqual(finish.json, { savedAs: '_evil_Report.pdf', size: content.length });
    const saved = path.join(h.receiveDir, '_evil_Report.pdf');
    const part = path.join(h.receiveDir, '.authdeck-partial', `${offer.transferId}.part`);
    assert.deepEqual(fs.readFileSync(saved), content);
    assert.deepEqual(h.marked, [part]);
    assert.deepEqual(fs.readdirSync(path.join(h.receiveDir, '.authdeck-partial')), []);
    assert.deepEqual(fs.readdirSync(path.join(h.home, 'transfers')).map((file) => path.extname(file)), ['.finished'], 'none is open; the finished one is remembered for a day');
    const progress = h.events.filter((e) => e.type === 'transfer.progress');
    assert.ok(progress.length >= 2);
    const { bytesPerSecond, ...last } = progress.at(-1) as Extract<AgentEvent, { type: 'transfer.progress' }>;
    assert.deepEqual(last, { type: 'transfer.progress', transferId: offer.transferId, deviceId: 'phone', direction: 'upload', name: '_evil_Report.pdf', bytesDone: content.length, bytesTotal: content.length });
    assert.ok(bytesPerSecond >= 0);
    assert.deepEqual(h.events.find((e) => e.type === 'transfer.ended'), {
      type: 'transfer.ended',
      transferId: offer.transferId,
      deviceId: 'phone',
      direction: 'upload',
      name: '_evil_Report.pdf',
      outcome: 'done',
      savedPath: saved,
      receiveDir: h.receiveDir,
    });
    const reuse = await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, offer.token);
    assert.deepEqual([reuse.status, reuse.json.error], [401, 'token_used']);
    assert.ok(!h.logs.join('\n').includes(offer.token), 'a token reached the log');
  });

  it('an empty file and a name already taken', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    fs.mkdirSync(h.receiveDir, { recursive: true });
    fs.writeFileSync(path.join(h.receiveDir, 'empty.txt'), 'mine');
    const offer = (await phone.request('file.offer', { name: 'empty.txt', size: 0 })).result;
    assert.equal(offer.chunkSize, 16 * MIB, 'the default chunk size');
    const finish = await call(h, 'POST', `/ft/v1/transfers/${offer.transferId}/finish`, offer.token, Buffer.from('{"sha256":[]}'));
    assert.deepEqual(finish.json, { savedAs: 'empty (1).txt', size: 0 });
    assert.equal(fs.readFileSync(path.join(h.receiveDir, 'empty.txt'), 'utf8'), 'mine');
    assert.equal(fs.statSync(path.join(h.receiveDir, 'empty (1).txt')).size, 0);
  });

  it('bad offers are refused before anything is written', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    for (const params of [{ name: '..', size: 1 }, { name: 'a', size: -1 }, { name: 'a', size: 2 ** 41 }, { name: 'a', size: 1, chunkSize: 1000 }, { size: 1 }, { name: 'a'.repeat(5000), size: 1 }]) {
      const reply = await phone.request('file.offer', params);
      assert.equal(reply.error?.code, 'bad_request', JSON.stringify(params));
    }
    assert.equal(fs.existsSync(h.receiveDir), false, 'the receive folder is made on first good offer only');
  });

  it('no room: insufficient_space with needed and free, and no .part; open uploads count as used', async () => {
    const h = await start({ freeBytes: async () => GIB });
    const phone = await h.pair('phone');
    const first = (await phone.request('file.offer', { name: 'a.bin', size: 600 * MIB })).result;
    assert.ok(first.transferId);
    const second = (await phone.request('file.offer', { name: 'b.bin', size: 600 * MIB })).result;
    assert.deepEqual(second, { port: TEST_PORTS.serviceTransfer, spkiSha256: h.files.endpoint.spkiSha256, refused: 'insufficient_space', needed: 600 * MIB + 256 * MIB, free: 424 * MIB });
    assert.equal(fs.readdirSync(path.join(h.receiveDir, '.authdeck-partial')).length, 1);
    await phone.request('file.cancel', { transferId: first.transferId });
    assert.ok((await phone.request('file.offer', { name: 'b.bin', size: 600 * MIB })).result.transferId, 'room again after the cancel');
  });

  it('bad chunks: wrong length, out of range, no length, a wrong manifest', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const offer = (await phone.request('file.offer', { name: 'a.bin', size: MIB + 10, chunkSize: MIB })).result;
    const base = `/ft/v1/transfers/${offer.transferId}`;
    assert.equal((await call(h, 'PUT', `${base}/chunks/1`, offer.token, Buffer.alloc(9))).json.error, 'wrong_length');
    assert.equal((await call(h, 'PUT', `${base}/chunks/2`, offer.token, Buffer.alloc(10))).json.error, 'chunk_out_of_range');
    assert.equal((await call(h, 'PUT', `${base}/chunks/1`, offer.token, undefined, { headers: { 'transfer-encoding': 'chunked' } })).status, 411);
    const tail = Buffer.alloc(10, 7);
    const head = Buffer.alloc(MIB, 1);
    await call(h, 'PUT', `${base}/chunks/1`, offer.token, tail);
    const early = await call(h, 'POST', `${base}/finish`, offer.token, Buffer.from('{"sha256":[]}'));
    assert.deepEqual([early.status, early.json.error, early.json.chunks], [409, 'chunks_missing', [0]]);
    await call(h, 'PUT', `${base}/chunks/0`, offer.token, head);
    const wrong = await call(h, 'POST', `${base}/finish`, offer.token, Buffer.from(JSON.stringify({ sha256: [sha(head), sha(head)] })));
    assert.deepEqual([wrong.status, wrong.json.error, wrong.json.chunks], [409, 'chunk_mismatch', [1]]);
    const status = await call(h, 'GET', base, offer.token);
    assert.deepEqual(status.json.chunks, [{ index: 0, sha256: sha(head) }], 'the mismatched chunk is reset');
    assert.equal((await call(h, 'GET', `${base}/data`, offer.token, undefined, { headers: { range: 'bytes=0-9' } })).json.error, 'wrong_direction');
  });
});

describe('tokens and lifetimes', () => {
  it('a 401 closes the connection; file.token gives a working token; another device\'s transfer is not found', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const tablet = await h.pair('tablet');
    const offer = (await phone.request('file.offer', { name: 'a.bin', size: MIB })).result;
    const refused = await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, 'ft1_forged');
    assert.deepEqual([refused.status, refused.json.error, refused.headers.connection], [401, 'token_unknown', 'close']);
    const theirs = await tablet.request('file.token', { transferId: offer.transferId });
    assert.equal(theirs.error?.code, 'not_found');
    const fresh = (await phone.request('file.token', { transferId: offer.transferId })).result;
    assert.deepEqual(Object.keys(fresh).sort(), ['port', 'spkiSha256', 'token', 'transferId']);
    assert.notEqual(fresh.token, offer.token);
    assert.equal((await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, fresh.token)).status, 200);
    const tabletOffer = (await tablet.request('file.offer', { name: 'b.bin', size: MIB })).result;
    const cross = await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, tabletOffer.token);
    assert.deepEqual([cross.status, cross.json.error], [401, 'token_wrong_transfer']);
  });

  it('a 401 on a chunk upload is read by the client before the connection closes', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const offer = (await phone.request('file.offer', { name: 'a.bin', size: 16 * MIB })).result;
    const refused = await call(h, 'PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, 'ft1_forged', crypto.randomBytes(16 * MIB));
    assert.deepEqual([refused.status, refused.json.error], [401, 'token_unknown']);
  });

  it('a token ends after 15 idle minutes', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const offer = (await phone.request('file.offer', { name: 'a.bin', size: MIB })).result;
    assert.equal((await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, offer.token)).status, 200);
    h.advance(TOKEN_IDLE_MS);
    assert.equal((await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, offer.token)).json.error, 'token_expired');
  });

  it('an upload never started ends after 10 minutes; a started one stays', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const idle = (await phone.request('file.offer', { name: 'idle.bin', size: MIB })).result;
    const started = (await phone.request('file.offer', { name: 'started.bin', size: MIB })).result;
    await call(h, 'GET', `/ft/v1/transfers/${started.transferId}`, started.token);
    h.advance(UNSTARTED_TTL_MS);
    h.files.sweep();
    const parts = await partsOnceOnly(1, h.receiveDir);
    assert.equal((await phone.request('file.token', { transferId: idle.transferId })).error?.code, 'not_found');
    assert.ok((await phone.request('file.token', { transferId: started.transferId })).result.token);
    assert.deepEqual(parts, [`${started.transferId}.part`]);
    assert.ok(h.events.some((e) => e.type === 'transfer.ended' && e.transferId === idle.transferId && e.outcome === 'expired'));
  });

  it('transfers survive an agent restart; the old token does not', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const content = crypto.randomBytes(2 * MIB);
    const offer = (await phone.request('file.offer', { name: 'a.bin', size: content.length, chunkSize: MIB })).result;
    const first = await call(h, 'PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, offer.token, content.subarray(0, MIB));
    await h.restartFiles();
    assert.equal((await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, offer.token)).status, 401);
    const fresh = (await phone.request('file.token', { transferId: offer.transferId })).result;
    const status = await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, fresh.token);
    assert.deepEqual(status.json.chunks, [{ index: 0, sha256: first.json.sha256 }]);
    const finish = await sendFile(h, { ...offer, token: fresh.token }, content);
    assert.equal(finish.status, 200);
    assert.deepEqual(fs.readFileSync(path.join(h.receiveDir, 'a.bin')), content);
  });

  it('after a restart, a .part swapped for a link is refused and the transfer ends; the link target is untouched', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const offer = (await phone.request('file.offer', { name: 'a.bin', size: MIB, chunkSize: MIB })).result;
    await h.restartFiles();
    const victim = path.join(tempDir(), 'victim');
    fs.writeFileSync(victim, 'secret', { mode: 0o600 });
    const partFile = path.join(h.receiveDir, '.authdeck-partial', `${offer.transferId}.part`);
    fs.rmSync(partFile);
    plantFileLink(victim, partFile);
    const fresh = (await phone.request('file.token', { transferId: offer.transferId })).result;
    const put = await call(h, 'PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, fresh.token, crypto.randomBytes(MIB));
    assert.deepEqual([put.status, put.json.error], [409, 'part_replaced']);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'secret');
    if (process.platform !== 'win32') assert.equal(fs.statSync(victim).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(partFile), false, 'the planted link is removed with the transfer');
    assert.ok(h.logs.some((line) => line.includes('was replaced by something else')));
    assert.ok(h.logs.every((line) => !line.includes(h.receiveDir) && !line.includes(victim)), 'logs name no path');
  });
});

describe('unpairing, cancelling and limits', () => {
  it('unpairing cancels the device\'s transfers and deletes their .part files', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const tablet = await h.pair('tablet');
    const mine = (await phone.request('file.offer', { name: 'a.bin', size: MIB })).result;
    const theirs = (await tablet.request('file.offer', { name: 'b.bin', size: MIB })).result;
    h.unpair('phone');
    assert.deepEqual(await partsOnceOnly(1, h.receiveDir), [`${theirs.transferId}.part`]);
    const after = await call(h, 'GET', `/ft/v1/transfers/${mine.transferId}`, mine.token);
    assert.deepEqual([after.status, after.json.error, after.headers.connection], [403, 'device_mismatch', 'close'], 'the device stops instead of asking for a token');
    assert.equal((await call(h, 'GET', `/ft/v1/transfers/${theirs.transferId}`, theirs.token)).status, 200);
  });

  it('file.cancel ends a transfer; cancelling another device\'s transfer does nothing', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const tablet = await h.pair('tablet');
    const offer = (await phone.request('file.offer', { name: 'a.bin', size: MIB })).result;
    assert.deepEqual((await tablet.request('file.cancel', { transferId: offer.transferId })).result, h.files.endpoint);
    assert.equal((await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, offer.token)).status, 200);
    assert.deepEqual((await phone.request('file.cancel', { transferId: offer.transferId })).result, h.files.endpoint);
    assert.equal((await call(h, 'GET', `/ft/v1/transfers/${offer.transferId}`, offer.token)).json.error, 'token_used');
    assert.deepEqual(fs.readdirSync(path.join(h.receiveDir, '.authdeck-partial')), []);
    assert.equal((await phone.request('file.cancel', {})).error?.code, 'bad_request');
  });

  it('a device gets at most 8 connections on the transfer port', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const offer = (await phone.request('file.offer', { name: 'a.bin', size: MIB })).result;
    const ca = fs.readFileSync(path.join(h.home, CERT_FILE));
    const sockets: tls.TLSSocket[] = [];
    /** A status request on its own kept-alive connection; resolves with the status code. */
    const statusOnNewSocket = async (): Promise<number> => {
      const socket = tls.connect({ host: '127.0.0.1', port: TEST_PORTS.serviceTransfer, ca, checkServerIdentity: () => undefined });
      sockets.push(socket);
      await once(socket, 'secureConnect');
      socket.write(`GET /ft/v1/transfers/${offer.transferId} HTTP/1.1\r\nHost: agent\r\nAuthorization: Bearer ${offer.token}\r\n\r\n`);
      const [first] = (await once(socket, 'data')) as [Buffer];
      return Number(/^HTTP\/1\.1 (\d{3})/.exec(first.toString('latin1'))?.[1]);
    };
    try {
      for (let i = 0; i < MAX_SOCKETS_PER_DEVICE; i++) assert.equal(await statusOnNewSocket(), 200);
      assert.equal(await statusOnNewSocket(), 503);
      sockets[0]!.destroy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(await statusOnNewSocket(), 200, 'room again once one closes');
    } finally {
      for (const socket of sockets) socket.destroy();
    }
  });
});

describe('offers from the computer', () => {
  it('a connected device gets file.offered, pulls, downloads and finishes; logs hold no source path', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const source = path.join(tempDir(), 'secret-folder', 'Holiday.mov');
    fs.mkdirSync(path.dirname(source));
    const content = crypto.randomBytes(MIB + 5);
    fs.writeFileSync(source, content);
    const offered = await h.files.offerToDevice('phone', source);
    const event = await phone.event('file.offered');
    assert.deepEqual(event.data, { offerId: offered.offerId, name: 'Holiday.mov', size: content.length });
    const pull = (await phone.request('file.pull', { offerId: offered.offerId, chunkSize: MIB })).result;
    assert.deepEqual([pull.name, pull.size, pull.chunkSize, pull.port, pull.spkiSha256], ['Holiday.mov', content.length, MIB, TEST_PORTS.serviceTransfer, h.files.endpoint.spkiSha256]);
    const pieces: Buffer[] = [];
    for (const [start, end] of [[0, MIB - 1], [MIB, MIB + 4]] as const) {
      const chunk = await call(h, 'GET', `/ft/v1/transfers/${pull.transferId}/data`, pull.token, undefined, { headers: { range: `bytes=${start}-${end}` } });
      assert.equal(chunk.status, 206);
      pieces.push(chunk.bytes);
    }
    assert.deepEqual(Buffer.concat(pieces), content);
    assert.equal((await phone.request('file.pull', { offerId: offered.offerId })).error?.code, 'not_found', 'an offer is pulled once');
    const status = await call(h, 'GET', `/ft/v1/transfers/${pull.transferId}`, pull.token);
    assert.deepEqual(status.json.chunks.map((c: { sha256: string }) => c.sha256), [sha(pieces[0]!), sha(pieces[1]!)]);
    assert.equal((await call(h, 'GET', `/ft/v1/transfers/${pull.transferId}/data`, pull.token, undefined, { headers: { range: 'bytes=0-9' } })).json.error, 'range_not_chunk');
    assert.deepEqual((await call(h, 'POST', `/ft/v1/transfers/${pull.transferId}/finish`, pull.token, Buffer.from('{}'))).json, { size: content.length });
    assert.ok(h.events.some((e) => e.type === 'transfer.ended' && e.direction === 'download' && e.outcome === 'done'));
    assert.ok(!h.logs.join('\n').includes('secret-folder'), h.logs.join('\n'));
  });

  it('an offline device gets the offer when it signs in; a changed file is refused; offers end after 10 minutes', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    phone.close();
    await phone.closed;
    const source = path.join(tempDir(), 'a.txt');
    fs.writeFileSync(source, 'hello');
    const offered = await h.files.offerToDevice('phone', source);
    const back = await h.reconnect('phone');
    assert.equal((await back.event('file.offered')).data.offerId, offered.offerId);
    fs.writeFileSync(source, 'changed!');
    assert.equal((await back.request('file.pull', { offerId: offered.offerId })).error?.code, 'not_found');
    const later = await h.files.offerToDevice('phone', source);
    h.advance(UNSTARTED_TTL_MS);
    h.files.sweep();
    assert.equal((await back.request('file.pull', { offerId: later.offerId })).error?.code, 'not_found');
    const declined = await h.files.offerToDevice('phone', source);
    await back.request('file.cancel', { offerId: declined.offerId });
    assert.equal((await back.request('file.pull', { offerId: declined.offerId })).error?.code, 'not_found');
    await assert.rejects(h.files.offerToDevice('stranger', source), /not paired/);
    await assert.rejects(h.files.offerToDevice('phone', path.dirname(source)), /not a file/);
  });

  it('a download fails with source_changed when the file changes mid-transfer', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const source = path.join(tempDir(), 'a.bin');
    fs.writeFileSync(source, crypto.randomBytes(MIB));
    const offered = await h.files.offerToDevice('phone', source);
    const pull = (await phone.request('file.pull', { offerId: offered.offerId, chunkSize: MIB })).result;
    fs.appendFileSync(source, 'x');
    const chunk = await call(h, 'GET', `/ft/v1/transfers/${pull.transferId}/data`, pull.token, undefined, { headers: { range: `bytes=0-${MIB - 1}` } });
    assert.deepEqual([chunk.status, chunk.json.error], [409, 'source_changed']);
  });

  it('tells the host how each offer ends, and the computer can cancel an offer or a running download', async () => {
    const h = await start();
    const phone = await h.pair('phone');
    const source = path.join(tempDir(), 'a.txt');
    fs.writeFileSync(source, 'hello');
    const endings = () => h.events.filter((e) => e.type === 'transfer.offerEnded').map((e) => (e.type === 'transfer.offerEnded' ? `${e.outcome}${e.transferId ? ':transfer' : ''}` : ''));

    const declined = await h.files.offerToDevice('phone', source);
    assert.deepEqual(h.events.find((e) => e.type === 'transfer.offered'), { type: 'transfer.offered', offerId: declined.offerId, deviceId: 'phone', name: 'a.txt', size: 5 });
    await phone.request('file.cancel', { offerId: declined.offerId });
    const expired = await h.files.offerToDevice('phone', source);
    h.advance(UNSTARTED_TTL_MS);
    h.files.sweep();
    const withdrawn = await h.files.offerToDevice('phone', source);
    assert.equal(await h.files.cancelOnComputer(withdrawn.offerId), true);
    assert.equal((await phone.request('file.pull', { offerId: withdrawn.offerId })).error?.code, 'not_found');
    const taken = await h.files.offerToDevice('phone', source);
    const pull = (await phone.request('file.pull', { offerId: taken.offerId })).result;
    assert.equal(await h.files.cancelOnComputer(pull.transferId), true);
    assert.equal(await h.files.cancelOnComputer(pull.transferId), false, 'already over');
    assert.equal((await call(h, 'GET', `/ft/v1/transfers/${pull.transferId}`, pull.token)).status, 401, 'its token died with it');
    const changed = await h.files.offerToDevice('phone', source);
    fs.writeFileSync(source, 'changed!');
    await phone.request('file.pull', { offerId: changed.offerId });
    const pending = await h.files.offerToDevice('phone', source);
    h.unpair('phone');
    assert.deepEqual(endings(), ['declined', 'expired', 'cancelled', 'accepted:transfer', 'changed', 'cancelled']);
    assert.ok(h.events.some((e) => e.type === 'transfer.ended' && e.transferId === pull.transferId && e.outcome === 'cancelled'));
    assert.ok([expired, pending].every((offer) => h.events.some((e) => e.type === 'transfer.offerEnded' && e.offerId === offer.offerId)));
  });
});

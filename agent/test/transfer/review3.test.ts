/**
 * Regression tests for AuthDeck 0.5.0 file-transfer bugs:
 * - cancel/unpair races with in-flight PUT/GET, zombie progress, FD leaks, partTampered locking
 * - backpressured GET /data disconnect (waitForDrain)
 * - file.pull serialization, error rollback, and unpair races
 * - FAT/exFAT chmod skip when !partPrivate
 * - POST /finish with JSON null / non-object body -> 400 bad_manifest
 * - early error replies with unread bodies close keep-alive connections
 * - isInside() rejecting `..`-prefixed filenames inside AUTHDECK_HOME
 * - early-reset socket rejection in TransferHttpsServer & download progress on retries/aborts
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import https from 'node:https';
import net, { type Socket } from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { afterEach, describe, it } from 'node:test';
import { AgentError } from '../../src/errors';
import type { TransferEvent } from '../../src/events';
import { CERT_FILE, loadOrCreateIdentity } from '../../src/transfer/cert';
import { TransferHttpsServer } from '../../src/transfer/httpsServer';
import { PARTIAL_DIR, type TransferRecord, type TransferStore } from '../../src/transfer/records';
import { FileTransfers, MAX_OPEN_TRANSFERS_PER_DEVICE, type FileTransfersDeps } from '../../src/transfer/service';
import { tempDir } from './helpers';

const MIB = 1024 * 1024;

interface Ticket {
  transferId: string;
  token: string;
  name?: string;
  size?: number;
  chunkSize?: number;
}

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

interface Rig {
  files: FileTransfers;
  home: string;
  receiveDir: string;
  events: TransferEvent[];
  logs: string[];
  paired: Set<string>;
  port: number;
  stop: () => Promise<void>;
}

let rig: Rig | null = null;
afterEach(async () => {
  await rig?.stop();
  rig = null;
});

async function startRig(overrides: Partial<FileTransfersDeps> = {}): Promise<Rig> {
  const root = tempDir('authdeck-r3-');
  const home = overrides.home ?? path.join(root, 'home');
  const receiveDir = path.join(root, 'Received');
  const events: TransferEvent[] = [];
  const logs: string[] = [];
  const paired = new Set(['phone', 'tablet']);
  const files = await FileTransfers.start({
    home,
    port: 0,
    host: '127.0.0.1',
    receiveDir: () => receiveDir,
    isPaired: (deviceId) => paired.has(deviceId),
    deviceName: (deviceId) => deviceId,
    platform: 'linux',
    log: (line) => logs.push(line),
    emit: (event) => events.push(event),
    freeBytes: async () => 100 * 1024 ** 3,
    markReceived: async () => {},
    ...overrides,
  });
  rig = { files, home, receiveDir, events, logs, paired, port: files.port, stop: () => files.stop() };
  return rig;
}

function sendHttps(
  port: number,
  method: string,
  urlPath: string,
  token: string | null,
  body?: Buffer,
  options: { agent?: https.Agent | false; headers?: Record<string, string | number> } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = { ...options.headers };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined && headers['content-length'] === undefined) headers['content-length'] = body.length;
    const req = https.request(
      { host: '127.0.0.1', port, method, path: urlPath, rejectUnauthorized: false, agent: options.agent ?? false, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          let parsed: Record<string, unknown> = {};
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            // Non-JSON body.
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: parsed });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function getDownloadChunk(port: number, ticket: Ticket, index: number, chunkSize: number, length: number): Promise<{ status: number; bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const start = index * chunkSize;
    const req = https.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: `/ft/v1/transfers/${ticket.transferId}/data`,
        rejectUnauthorized: false,
        agent: false,
        headers: { authorization: `Bearer ${ticket.token}`, range: `bytes=${start}-${start + length - 1}` },
      },
      (res) => {
        const pieces: Buffer[] = [];
        res.on('data', (p: Buffer) => pieces.push(p));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, bytes: Buffer.concat(pieces) }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const sha256 = (buf: Buffer): string => crypto.createHash('sha256').update(buf).digest('hex');

describe('in-flight cancel/unpair races and zombie progress', () => {
  it('cancelling an upload mid-PUT stops cleanly, deletes .part, and emits no zombie transfer.progress', async () => {
    let now = 1_000_000;
    const r = await startRig({ now: () => now });
    const ticket = (await r.files.handleLink('phone', 'file.offer', { name: 'stream.bin', size: 2 * MIB, chunkSize: 2 * MIB })) as Ticket;

    const req = https.request({
      host: '127.0.0.1',
      port: r.port,
      method: 'PUT',
      path: `/ft/v1/transfers/${ticket.transferId}/chunks/0`,
      rejectUnauthorized: false,
      agent: false,
      headers: { authorization: `Bearer ${ticket.token}`, 'content-length': 2 * MIB },
    });
    const reqClosed = new Promise<void>((resolve) => {
      req.on('error', () => resolve());
      req.on('close', () => resolve());
    });
    req.write(crypto.randomBytes(MIB));
    await new Promise((resolve) => setTimeout(resolve, 100));

    now += 1000;
    assert.equal(await r.files.cancelOnComputer(ticket.transferId), true);
    await reqClosed;
    await new Promise((resolve) => setTimeout(resolve, 50));

    const endedIndex = r.events.findIndex((e) => e.type === 'transfer.ended' && e.transferId === ticket.transferId);
    assert.ok(endedIndex >= 0, 'transfer.ended was emitted');
    const zombieProgress = r.events.slice(endedIndex + 1).filter((e) => e.type === 'transfer.progress' && e.transferId === ticket.transferId);
    assert.deepEqual(zombieProgress, [], 'no progress events emitted after transfer.ended');
    assert.deepEqual(fs.readdirSync(path.join(r.receiveDir, PARTIAL_DIR)), []);
  });

  it('backpressured GET /data disconnect aborts cleanly without hanging waitForDrain', async () => {
    let now = 1_000_000;
    const r = await startRig({ now: () => now });
    const source = path.join(tempDir('authdeck-r3-src-'), 'big.bin');
    fs.writeFileSync(source, crypto.randomBytes(16 * MIB));
    const offer = await r.files.offerToDevice('phone', source);
    const ticket = (await r.files.handleLink('phone', 'file.pull', { offerId: offer.offerId, chunkSize: 16 * MIB })) as Ticket;

    // Open a raw TLS socket, send the range request, pause reads so server hits backpressure, then reset.
    const ca = fs.readFileSync(path.join(r.home, CERT_FILE));
    const socket = tls.connect({ host: '127.0.0.1', port: r.port, ca, checkServerIdentity: () => undefined });
    await new Promise<void>((resolve, reject) => {
      socket.once('secureConnect', resolve);
      socket.once('error', reject);
    });
    socket.on('error', () => {});
    socket.pause();
    socket.write(`GET /ft/v1/transfers/${ticket.transferId}/data HTTP/1.1\r\nHost: agent\r\nAuthorization: Bearer ${ticket.token}\r\nRange: bytes=0-${16 * MIB - 1}\r\n\r\n`);
    await new Promise((resolve) => setTimeout(resolve, 150));
    socket.destroy();

    // Stop waits for downloadsInFlight to settle; before the fix, once(res, 'drain') hung forever.
    const started = Date.now();
    await r.stop();
    rig = null;
    assert.ok(Date.now() - started < 3000, 'stop() settled promptly after backpressured disconnect');
  });

  it('cancelling a backpressured download mid-GET settles cleanly and emits no zombie progress', async () => {
    let now = 1_000_000;
    const r = await startRig({ now: () => now });
    const source = path.join(tempDir('authdeck-r3-src-'), 'dl.bin');
    fs.writeFileSync(source, crypto.randomBytes(16 * MIB));
    const offer = await r.files.offerToDevice('phone', source);
    const ticket = (await r.files.handleLink('phone', 'file.pull', { offerId: offer.offerId, chunkSize: 16 * MIB })) as Ticket;

    const ca = fs.readFileSync(path.join(r.home, CERT_FILE));
    const socket = tls.connect({ host: '127.0.0.1', port: r.port, ca, checkServerIdentity: () => undefined });
    await new Promise<void>((resolve, reject) => {
      socket.once('secureConnect', resolve);
      socket.once('error', reject);
    });
    socket.on('error', () => {});
    socket.pause();
    socket.write(`GET /ft/v1/transfers/${ticket.transferId}/data HTTP/1.1\r\nHost: agent\r\nAuthorization: Bearer ${ticket.token}\r\nRange: bytes=0-${16 * MIB - 1}\r\n\r\n`);
    await new Promise((resolve) => setTimeout(resolve, 100));

    now += 1000;
    const started = Date.now();
    assert.equal(await r.files.cancelOnComputer(ticket.transferId), true);
    assert.ok(Date.now() - started < 3000, 'cancelOnComputer did not hang');
    socket.destroy();

    const endedIndex = r.events.findIndex((e) => e.type === 'transfer.ended' && e.transferId === ticket.transferId);
    assert.ok(endedIndex >= 0);
    const zombies = r.events.slice(endedIndex + 1).filter((e) => e.type === 'transfer.progress' && e.transferId === ticket.transferId);
    assert.deepEqual(zombies, []);
  });

  it('tampered .part detected during PUT /chunks routes through exclusive and never races with cancel', async (t) => {
    if (process.platform === 'win32') return t.skip('symlinks need privilege on Windows');
    const home = path.join(tempDir('authdeck-r3-tamp-'), 'home');
    const r1 = await startRig({ home });
    const ticket = (await r1.files.handleLink('phone', 'file.offer', { name: 'race.bin', size: MIB, chunkSize: MIB })) as Ticket;
    const receiveDir = r1.receiveDir;
    await r1.stop();
    rig = null;

    const victim = path.join(tempDir('authdeck-r3-victim-'), 'secret');
    fs.writeFileSync(victim, 'keep', { mode: 0o600 });
    const partFile = path.join(receiveDir, PARTIAL_DIR, `${ticket.transferId}.part`);
    fs.rmSync(partFile);
    fs.symlinkSync(victim, partFile);

    const r2 = await startRig({ home, receiveDir: () => receiveDir });
    const fresh = (await r2.files.handleLink('phone', 'file.token', { transferId: ticket.transferId })) as Ticket;
    const [putReply] = await Promise.all([
      sendHttps(r2.port, 'PUT', `/ft/v1/transfers/${ticket.transferId}/chunks/0`, fresh.token, crypto.randomBytes(MIB)),
      r2.files.cancelOnComputer(ticket.transferId),
    ]);
    assert.ok([401, 404, 409].includes(putReply.status), `got ${putReply.status} ${JSON.stringify(putReply.body)}`);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'keep');
    assert.equal(fs.existsSync(partFile), false);
    assert.equal(r2.events.filter((e) => e.type === 'transfer.ended' && e.transferId === ticket.transferId).length, 1);
  });

  it('partHandle and sourceHandle close an opened handle and return 404 if the transfer is removed mid-open', async () => {
    const r = await startRig();
    const ticket = (await r.files.handleLink('phone', 'file.offer', { name: 'midopen.bin', size: MIB, chunkSize: MIB })) as Ticket;
    const internal = r.files as unknown as {
      transfers: TransferStore;
      routes: {
        closeFile(id: string): Promise<void>;
        openFiles: Map<string, Promise<fsp.FileHandle>>;
        partHandle(record: TransferRecord): Promise<fsp.FileHandle>;
        sourceHandle(record: TransferRecord): Promise<fsp.FileHandle>;
      };
    };
    // Simulate a handle still opening while the transfer is removed from TransferStore.
    const uploadRecord = internal.transfers.get(ticket.transferId)!;
    await internal.routes.closeFile(ticket.transferId);
    let closedUploadHandle = false;
    let releaseUploadOpen!: (h: fsp.FileHandle) => void;
    internal.routes.openFiles.set(
      ticket.transferId,
      new Promise<fsp.FileHandle>((resolve) => (releaseUploadOpen = resolve)),
    );
    const uploadPending = internal.routes.partHandle(uploadRecord);
    await internal.transfers.remove(ticket.transferId);
    releaseUploadOpen({ close: async () => void (closedUploadHandle = true) } as unknown as fsp.FileHandle);
    await assert.rejects(uploadPending, { status: 404, code: 'transfer_unknown' });
    assert.equal(closedUploadHandle, true);
    assert.equal(internal.routes.openFiles.has(ticket.transferId), false);

    // Same check for sourceHandle on a download.
    const source = path.join(tempDir('authdeck-r3-srcopen-'), 'a.bin');
    fs.writeFileSync(source, 'bytes');
    const offer = await r.files.offerToDevice('phone', source);
    const dl = (await r.files.handleLink('phone', 'file.pull', { offerId: offer.offerId, chunkSize: MIB })) as Ticket;
    const dlRecord = internal.transfers.get(dl.transferId)!;
    await internal.routes.closeFile(dl.transferId);
    let closedDlHandle = false;
    let releaseDlOpen!: (h: fsp.FileHandle) => void;
    internal.routes.openFiles.set(
      dl.transferId,
      new Promise<fsp.FileHandle>((resolve) => (releaseDlOpen = resolve)),
    );
    const dlPending = internal.routes.sourceHandle(dlRecord);
    await internal.transfers.remove(dl.transferId);
    releaseDlOpen({ close: async () => void (closedDlHandle = true) } as unknown as fsp.FileHandle);
    await assert.rejects(dlPending, { status: 404, code: 'transfer_unknown' });
    assert.equal(closedDlHandle, true);
    assert.equal(internal.routes.openFiles.has(dl.transferId), false);
  });
});

describe('file.pull concurrency, error rollback, and unpair races', () => {
  it('concurrent file.pull calls are serialized and respect MAX_OPEN_TRANSFERS_PER_DEVICE', async () => {
    const r = await startRig();
    const source = path.join(tempDir('authdeck-r3-pull-'), 'file.bin');
    fs.writeFileSync(source, 'data');
    const total = MAX_OPEN_TRANSFERS_PER_DEVICE + 4;
    const offers = [];
    for (let i = 0; i < total; i++) offers.push(await r.files.offerToDevice('phone', source));

    const results = await Promise.allSettled(offers.map((o) => r.files.handleLink('phone', 'file.pull', { offerId: o.offerId, chunkSize: MIB })));
    const ok = results.filter((res) => res.status === 'fulfilled');
    const rejected = results.filter((res): res is PromiseRejectedResult => res.status === 'rejected');
    assert.equal(ok.length, MAX_OPEN_TRANSFERS_PER_DEVICE);
    assert.equal(rejected.length, 4);
    for (const rej of rejected) assert.equal((rej.reason as AgentError).code, 'rate_limited');
  });

  it('non-SourceChangedError during pull emits transfer.offerEnded so authdeck send never hangs', async (t) => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('POSIX file permissions');
    const r = await startRig();
    const source = path.join(tempDir('authdeck-r3-perm-'), 'secret.bin');
    fs.writeFileSync(source, 'data', { mode: 0o600 });
    const offer = await r.files.offerToDevice('phone', source);
    fs.chmodSync(source, 0o000);
    try {
      await assert.rejects(r.files.handleLink('phone', 'file.pull', { offerId: offer.offerId, chunkSize: MIB }), (err: unknown) => err instanceof AgentError && err.code === 'failed');
      assert.ok(r.events.some((e) => e.type === 'transfer.offerEnded' && e.offerId === offer.offerId && e.outcome === 'cancelled'));
    } finally {
      fs.chmodSync(source, 0o600);
    }
  });

  it('transfers.add failure rolls back state, closes handles, deletes .part, and emits offerEnded on pull', async (t) => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('POSIX directory permissions');
    const r = await startRig();
    const source = path.join(tempDir('authdeck-r3-add-'), 'a.bin');
    fs.writeFileSync(source, 'hello');
    const offer = await r.files.offerToDevice('phone', source);
    const transfersDir = path.join(r.home, 'transfers');
    fs.chmodSync(transfersDir, 0o500);
    try {
      await assert.rejects(r.files.handleLink('phone', 'file.pull', { offerId: offer.offerId, chunkSize: MIB }), (err: unknown) => err instanceof AgentError && err.code === 'failed');
      assert.ok(r.events.some((e) => e.type === 'transfer.offerEnded' && e.offerId === offer.offerId && e.outcome === 'cancelled'));

      await assert.rejects(r.files.handleLink('phone', 'file.offer', { name: 'fail.bin', size: MIB, chunkSize: MIB }), (err: unknown) => err instanceof AgentError && err.code === 'failed');
      assert.deepEqual(fs.readdirSync(path.join(r.receiveDir, PARTIAL_DIR)), [], '.part rolled back');
      const internal = r.files as unknown as { transfers: TransferStore; routes: { openFiles: Map<string, unknown> } };
      assert.equal(internal.transfers.all().length, 0, 'no leaked records');
      assert.equal(internal.routes.openFiles.size, 0, 'no leaked handles');
    } finally {
      fs.chmodSync(transfersDir, 0o700);
    }
  });

  it('unpairing while transfers.add is in flight aborts file.pull without emitting accepted or issuing a ticket', async () => {
    const r = await startRig();
    const source = path.join(tempDir('authdeck-r3-unpair-'), 'a.bin');
    fs.writeFileSync(source, 'hello');
    const offer = await r.files.offerToDevice('phone', source);

    const internal = r.files as unknown as { transfers: TransferStore };
    const origAdd = internal.transfers.add.bind(internal.transfers);
    internal.transfers.add = async (record: TransferRecord) => {
      await origAdd(record);
      r.paired.delete('phone');
      r.files.deviceUnpaired('phone');
    };

    await assert.rejects(
      r.files.handleLink('phone', 'file.pull', { offerId: offer.offerId, chunkSize: MIB }),
      (err: unknown) => err instanceof AgentError && err.code === 'unauthorized',
    );
    const offerEnds = r.events.filter((e) => e.type === 'transfer.offerEnded' && e.offerId === offer.offerId);
    assert.equal(offerEnds.length, 1);
    assert.equal(offerEnds[0]!.type === 'transfer.offerEnded' && offerEnds[0]!.outcome, 'cancelled');
    assert.equal(internal.transfers.all().length, 0);
  });
});

describe('finish edge cases, FAT/exFAT chmod, keep-alive error closing, and isInside', () => {
  it('skips handle.chmod when !record.partPrivate (FAT/exFAT or Windows)', async () => {
    const r = await startRig({ platform: 'windows' });
    const bytes = crypto.randomBytes(MIB);
    const ticket = (await r.files.handleLink('phone', 'file.offer', { name: 'fat.bin', size: MIB, chunkSize: MIB })) as Ticket;
    assert.equal((await sendHttps(r.port, 'PUT', `/ft/v1/transfers/${ticket.transferId}/chunks/0`, ticket.token, bytes)).status, 200);

    // Replace chmod on the adopted handle so calling it would throw EPERM (as on Linux FAT/exFAT).
    const internal = r.files as unknown as { routes: { openFiles: Map<string, Promise<fsp.FileHandle>> } };
    const handle = await internal.routes.openFiles.get(ticket.transferId)!;
    let chmodCalled = false;
    handle.chmod = async () => {
      chmodCalled = true;
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    };

    const reply = await sendHttps(r.port, 'POST', `/ft/v1/transfers/${ticket.transferId}/finish`, ticket.token, Buffer.from(JSON.stringify({ sha256: [sha256(bytes)] })));
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(chmodCalled, false);
  });

  it('POST /finish with JSON null or non-object returns 400 bad_manifest instead of 500', async () => {
    const r = await startRig();
    const bytes = crypto.randomBytes(MIB);
    const ticket = (await r.files.handleLink('phone', 'file.offer', { name: 'a.bin', size: MIB, chunkSize: MIB })) as Ticket;
    assert.equal((await sendHttps(r.port, 'PUT', `/ft/v1/transfers/${ticket.transferId}/chunks/0`, ticket.token, bytes)).status, 200);

    for (const payload of ['null', '123', '"hello"', '[]', 'true']) {
      const reply = await sendHttps(r.port, 'POST', `/ft/v1/transfers/${ticket.transferId}/finish`, ticket.token, Buffer.from(payload));
      assert.deepEqual([reply.status, reply.body.error], [400, 'bad_manifest'], payload);
    }
  });

  it('early error replies with unread bodies and 413 set Connection: close', async () => {
    const r = await startRig();
    const ticket = (await r.files.handleLink('phone', 'file.offer', { name: 'a.bin', size: 2 * MIB, chunkSize: 2 * MIB })) as Ticket;
    const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: false });
    try {
      // Wrong Content-Length with a large unread body on a keep-alive agent.
      const wrong = await sendHttps(r.port, 'PUT', `/ft/v1/transfers/${ticket.transferId}/chunks/0`, ticket.token, crypto.randomBytes(MIB), { agent });
      assert.deepEqual([wrong.status, wrong.body.error, wrong.headers.connection], [400, 'wrong_length', 'close']);

      // JSON body > 1 MiB -> 413 body_too_large must close too.
      const tooBig = await sendHttps(r.port, 'POST', `/ft/v1/transfers/${ticket.transferId}/finish`, ticket.token, Buffer.alloc(MIB + 64, 0x20), { agent });
      assert.deepEqual([tooBig.status, tooBig.body.error, tooBig.headers.connection], [413, 'body_too_large', 'close']);
    } finally {
      agent.destroy();
    }
  });

  it('isInside refuses ..-prefixed filenames inside AUTHDECK_HOME while allowing sibling directories', async () => {
    const r = await startRig();
    const dotDotFile = path.join(r.home, '..secret');
    fs.writeFileSync(dotDotFile, 'private');
    await assert.rejects(r.files.offerToDevice('phone', dotDotFile), /AuthDeck Agent's own files/);

    const siblingDir = `${r.home}-other`;
    fs.mkdirSync(siblingDir, { recursive: true });
    const siblingFile = path.join(siblingDir, 'ok.txt');
    fs.writeFileSync(siblingFile, 'public');
    const offered = await r.files.offerToDevice('phone', siblingFile);
    assert.equal(offered.name, 'ok.txt');
  });
});

describe('early-reset sockets and retried download progress', () => {
  it('TransferHttpsServer rejects destroyed sockets or sockets missing remoteAddress/remotePort', async () => {
    const home = tempDir('authdeck-r3-tls-');
    const server = new TransferHttpsServer(loadOrCreateIdentity(home), (_req, res) => res.end());
    const rawServer = (server as unknown as { server: EventEmitter }).server;
    const connectionHandler = rawServer.listeners('connection').at(-1) as (socket: Socket) => void;

    const unconnected = new net.Socket(); // remoteAddress and remotePort are undefined
    const destroyed = new net.Socket();
    destroyed.destroy();
    const zeroPort = Object.defineProperties(new net.Socket(), {
      remoteAddress: { value: '127.0.0.1' },
      remotePort: { value: 0 },
    });

    for (const sock of [unconnected, destroyed, zeroPort]) {
      connectionHandler(sock);
      assert.equal(sock.destroyed, true);
    }
    assert.equal(server.limits.size, 0, 'no ?|0 entry admitted');
    await server.close();
  });

  it('retried and aborted download chunks never inflate progress past actual bytes done', async () => {
    let now = 1_000_000;
    const r = await startRig({ now: () => (now += 500), faults: { dropChunk: 0 } });
    const source = path.join(tempDir('authdeck-r3-prog-'), 'four.bin');
    fs.writeFileSync(source, crypto.randomBytes(4 * MIB));
    const offer = await r.files.offerToDevice('phone', source);
    const ticket = (await r.files.handleLink('phone', 'file.pull', { offerId: offer.offerId, chunkSize: 2 * MIB })) as Ticket;

    // First attempt at chunk 0 drops halfway (after 1 MiB) -> progress must roll back to 0.
    await assert.rejects(getDownloadChunk(r.port, ticket, 0, 2 * MIB, 2 * MIB));
    const afterDrop = r.events.filter((e): e is Extract<TransferEvent, { type: 'transfer.progress' }> => e.type === 'transfer.progress' && e.transferId === ticket.transferId);
    assert.equal(afterDrop.at(-1)!.bytesDone, 0, 'progress rolled back to 0 after aborted chunk');

    // Retry chunk 0 (succeeds -> 2 MiB done).
    assert.equal((await getDownloadChunk(r.port, ticket, 0, 2 * MIB, 2 * MIB)).status, 206);

    // Re-download already-served chunk 0 -> must NOT double-count up to 4 MiB!
    assert.equal((await getDownloadChunk(r.port, ticket, 0, 2 * MIB, 2 * MIB)).status, 206);

    const progress = r.events.filter((e): e is Extract<TransferEvent, { type: 'transfer.progress' }> => e.type === 'transfer.progress' && e.transferId === ticket.transferId);
    assert.ok(progress.length > 0);
    assert.ok(
      progress.every((p) => p.bytesDone <= 2 * MIB),
      `progress inflated past chunk 0 size: ${progress.map((p) => p.bytesDone).join(', ')}`,
    );
    assert.equal(progress.at(-1)!.bytesDone, 2 * MIB);
  });
});

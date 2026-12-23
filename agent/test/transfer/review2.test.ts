/**
 * Review 2 of file transfer, the fixes beyond the PoCs in test/ftattacks2: file-system errors in
 * the log, finish against chunk PUTs and cancel, download finish, the held-open download source,
 * record checks, clean-up names and Windows console names. Agents on ports 47800–47809, folders
 * under the repo's .t/ftattacks2, removed afterwards.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { AgentError } from '../../src/errors';
import { KEY_FILE } from '../../src/transfer/cert';
import { removeStaleParts, STALE_PART_MS } from '../../src/transfer/cleanup';
import { sanitizeName } from '../../src/transfer/names';
import { PARTIAL_DIR } from '../../src/transfer/records';
import { FORBIDDEN, forbidWriting, needsFileLinks, plantFileLink, plantFolderLink } from '../helpers/disk';
import { request, scratchDir, sha256, startRig, type Reply, type Rig } from '../ftattacks2/harness';

const MIB = 1024 * 1024;
const PORTS = { fsError: 47800, putDuringFinish: 47801, cancelDuringFinish: 47802, downloadFinish: 47803, heldSource: 47804, records: 47805, agentHome: 47806 } as const;

interface Ticket {
  transferId: string;
  token: string;
}

let rig: Rig | null = null;
afterEach(async () => {
  await rig?.stop();
  rig = null;
});

const offerUpload = async (files: Rig['files'], name: string, size: number): Promise<Ticket> =>
  (await files.handleLink('phone', 'file.offer', { name, size, chunkSize: MIB })) as Ticket;

const putChunk = (port: number, ticket: Ticket, index: number, bytes: Buffer): Promise<Reply> =>
  request(port, 'PUT', `/ft/v1/transfers/${ticket.transferId}/chunks/${index}`, ticket.token, bytes);

const finish = (port: number, ticket: Ticket, manifest?: string[]): Promise<Reply> =>
  request(port, 'POST', `/ft/v1/transfers/${ticket.transferId}/finish`, ticket.token, Buffer.from(JSON.stringify(manifest ? { sha256: manifest } : {})));

/** Reads one chunk of a download; resolves with the status and the raw bytes. */
function getChunk(port: number, ticket: Ticket, index: number, length: number): Promise<{ status: number; bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const start = index * MIB;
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
        res.on('data', (piece: Buffer) => pieces.push(piece));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, bytes: Buffer.concat(pieces) }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/** Files placed in the receive folder (the partial folder left out). */
const placedFiles = (receiveDir: string): string[] => (fs.existsSync(receiveDir) ? fs.readdirSync(receiveDir).filter((name) => name !== PARTIAL_DIR) : []);

describe('file-system errors in file.* methods', () => {
  it('a forbidden folder while making the partial folder is logged by code and short id, with no path', { skip: process.getuid?.() === 0 }, async () => {
    const root = scratchDir('eacces');
    const receiveDir = path.join(root, 'Received');
    fs.mkdirSync(receiveDir);
    const allowAgain = forbidWriting(receiveDir);
    try {
      rig = await startRig(PORTS.fsError, { receiveDir: () => receiveDir });
      const refused = await rig.files.handleLink('phone', 'file.offer', { name: 'a.bin', size: MIB, chunkSize: MIB }).catch((err: unknown) => err);
      assert.ok(refused instanceof AgentError, 'the device gets a plain AgentError');
      const log = rig.logs.join('\n');
      assert.match(log, new RegExp(`file\\.offer failed on the computer \\(${FORBIDDEN}, transfer [0-9a-f]{8}\\)`));
      assert.ok(!log.includes(root) && !log.includes(path.sep + PARTIAL_DIR), `the log names a path: ${log}`);
    } finally {
      allowAgain();
    }
  });
});

describe('finish of an upload', () => {
  it('waits for a chunk already arriving and refuses new chunk PUTs while it runs', async () => {
    rig = await startRig(PORTS.putDuringFinish);
    // A 1-byte last chunk: the refused late PUT is tiny, so its reply never races its own body.
    const chunks = [crypto.randomBytes(MIB), crypto.randomBytes(MIB), crypto.randomBytes(1)] as const;
    const ticket = await offerUpload(rig.files, 'three.bin', 2 * MIB + 1);
    assert.equal((await putChunk(PORTS.putDuringFinish, ticket, 0, chunks[0])).status, 200);
    assert.equal((await putChunk(PORTS.putDuringFinish, ticket, 2, chunks[2])).status, 200);

    // Chunk 1 arrives slowly: half now, the rest after finish has started.
    let chunkOneReply!: Promise<number>;
    const slow = https.request({
      host: '127.0.0.1',
      port: PORTS.putDuringFinish,
      method: 'PUT',
      path: `/ft/v1/transfers/${ticket.transferId}/chunks/1`,
      rejectUnauthorized: false,
      agent: false,
      headers: { authorization: `Bearer ${ticket.token}`, 'content-length': MIB },
    });
    chunkOneReply = new Promise((resolve, reject) => {
      slow.on('response', (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      slow.on('error', reject);
    });
    slow.write(chunks[1].subarray(0, MIB / 2));
    await new Promise((resolve) => setTimeout(resolve, 200));

    const finishing = finish(PORTS.putDuringFinish, ticket, chunks.map(sha256));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const lateChunk = await putChunk(PORTS.putDuringFinish, ticket, 2, chunks[2]);
    assert.equal(lateChunk.status, 409, 'a chunk PUT after finish started is refused');
    assert.equal(lateChunk.body.error, 'chunk_busy');
    assert.match(String(lateChunk.body.message), /finishing/);

    slow.end(chunks[1].subarray(MIB / 2));
    assert.equal(await chunkOneReply, 200, 'the chunk already arriving is stored');
    const done = await finishing;
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.ok(fs.readFileSync(path.join(rig.receiveDir, String(done.body.savedAs))).equals(Buffer.concat(chunks)));
  });

  it('and a cancel never interleave: a placed file is always marked before placement, a cancelled one never placed', async () => {
    const markedParts = new Set<string>();
    const idToName = new Map<string, string>();
    rig = await startRig(PORTS.cancelDuringFinish, {
      markReceived: async (file) => {
        const id = path.basename(file, '.part');
        const expectedName = idToName.get(id);
        if (expectedName) assert.equal(fs.existsSync(path.join(rig!.receiveDir, expectedName)), false, 'marked before moving into receiveDir');
        markedParts.add(id);
      },
    });
    const outcomes = new Set<number>();
    const placedIds = new Set<string>();
    for (let trial = 0; trial < 12; trial++) {
      const bytes = crypto.randomBytes(MIB);
      const name = `race${trial}.bin`;
      const ticket = await offerUpload(rig.files, name, MIB);
      idToName.set(ticket.transferId, name);
      assert.equal((await putChunk(PORTS.cancelDuringFinish, ticket, 0, bytes)).status, 200);
      const finishing = finish(PORTS.cancelDuringFinish, ticket, [sha256(bytes)]);
      await new Promise((resolve) => setTimeout(resolve, trial));
      await rig.files.handleLink('phone', 'file.cancel', { transferId: ticket.transferId });
      const reply = await finishing;
      outcomes.add(reply.status);
      if (reply.status === 200) placedIds.add(ticket.transferId);
      // 200: finish went first. 401 or 404: the cancel did, before or after finish was let in.
      assert.ok([200, 401, 404].includes(reply.status), `finish ended ${reply.status} ${JSON.stringify(reply.body)}`);
    }
    const placed = placedFiles(rig.receiveDir);
    assert.deepEqual(
      placed.sort(),
      [...placedIds].map((id) => idToName.get(id)!).sort(),
      'only finished uploads were placed',
    );
    assert.deepEqual([...markedParts].sort(), [...placedIds].sort(), 'every placed file got its quarantine mark before placement, and no other file was marked');
    console.log(`finish outcomes across the trials: ${[...outcomes].join(', ')}; placed ${placed.length}`);
  });
});

describe('finish of a download', () => {
  it('is refused with chunks_missing until every chunk was served once', async () => {
    rig = await startRig(PORTS.downloadFinish);
    const source = path.join(scratchDir('dl'), 'two.bin');
    const content = crypto.randomBytes(2 * MIB);
    fs.writeFileSync(source, content);
    const offer = await rig.files.offerToDevice('phone', source);
    const ticket = (await rig.files.handleLink('phone', 'file.pull', { offerId: offer.offerId, chunkSize: MIB })) as Ticket;

    const early = await finish(PORTS.downloadFinish, ticket);
    assert.equal(early.status, 409);
    assert.equal(early.body.error, 'chunks_missing');
    assert.deepEqual(early.body.chunks, [0, 1]);

    assert.equal((await getChunk(PORTS.downloadFinish, ticket, 0, MIB)).status, 206);
    assert.deepEqual((await finish(PORTS.downloadFinish, ticket)).body.chunks, [1]);
    assert.equal((await getChunk(PORTS.downloadFinish, ticket, 1, MIB)).status, 206);
    assert.equal((await finish(PORTS.downloadFinish, ticket)).status, 200);
  });
});

describe('a download source', () => {
  it('is served from the handle opened at pull, not the path, and refused after a restart once swapped', async () => {
    const root = scratchDir('held');
    const home = path.join(root, 'home');
    rig = await startRig(PORTS.heldSource, { home });
    const source = path.join(root, 'photo.jpg');
    const content = crypto.randomBytes(MIB);
    fs.writeFileSync(source, content);
    const offer = await rig.files.offerToDevice('phone', source);
    const ticket = (await rig.files.handleLink('phone', 'file.pull', { offerId: offer.offerId, chunkSize: MIB })) as Ticket;

    // Swap the path for a link to another file of the same size and modification time.
    const { mtime } = fs.statSync(source);
    const other = path.join(root, 'secret.txt');
    fs.writeFileSync(other, crypto.randomBytes(MIB));
    fs.utimesSync(other, mtime, mtime);
    fs.renameSync(source, path.join(root, 'moved.jpg'));
    plantFileLink(other, source);

    const served = await getChunk(PORTS.heldSource, ticket, 0, MIB);
    assert.equal(served.status, 206);
    assert.ok(served.bytes.equals(content), 'the offered bytes were served, not the swapped-in file');

    await rig.stop();
    rig = await startRig(PORTS.heldSource, { home });
    const fresh = (await rig.files.handleLink('phone', 'file.token', { transferId: ticket.transferId })) as Ticket;
    const afterRestart = await getChunk(PORTS.heldSource, fresh, 0, MIB);
    assert.equal(afterRestart.status, 409, 'a reopened source must be the offered file');
    assert.match(afterRestart.bytes.toString(), /source_changed/);
  });

  it('from the agent home is refused when reached through a link', async () => {
    rig = await startRig(PORTS.agentHome);
    const folder = path.join(scratchDir('link'), 'holiday');
    plantFolderLink(rig.home, folder);
    await assert.rejects(rig.files.offerToDevice('phone', path.join(folder, KEY_FILE)), /AuthDeck Agent's own files/);
  });

  it('from the agent home is refused when reached through a link to the file', needsFileLinks, async () => {
    rig = await startRig(PORTS.agentHome);
    const link = path.join(scratchDir('link'), 'innocent.pem');
    fs.symlinkSync(path.join(rig.home, KEY_FILE), link);
    await assert.rejects(rig.files.offerToDevice('phone', link), /AuthDeck Agent's own files/);
  });

  it('from the agent home is refused under every other spelling Windows has for it', { skip: process.platform !== 'win32' && 'Windows paths' }, async () => {
    rig = await startRig(PORTS.agentHome);
    const key = path.join(rig.home, KEY_FILE);
    const short = spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${key}") do @echo %~sI"`], { encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true }).stdout.trim();
    for (const spelling of [key.toUpperCase(), key.replaceAll('\\', '/'), `\\\\?\\${key}`, `\\\\.\\${key}`, `${key}.`, `${key} `, `${key}::$DATA`, short]) {
      await assert.rejects(rig.files.offerToDevice('phone', spelling), /AuthDeck Agent's own files|not a file that can be read/, spelling);
    }
  });
});

describe('transfer records on load', () => {
  function rewriteRecord(home: string, id: string, change: (record: Record<string, unknown>) => void): void {
    const file = path.join(home, 'transfers', `${id}.json`);
    const record = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    change(record);
    fs.writeFileSync(file, JSON.stringify(record));
  }

  it('are refused with a relative receive folder, or a download without the source identity', async () => {
    const root = scratchDir('records');
    const home = path.join(root, 'home');
    rig = await startRig(PORTS.records, { home });
    const upload = await offerUpload(rig.files, 'a.bin', MIB);
    const source = path.join(root, 'b.bin');
    fs.writeFileSync(source, 'bytes');
    const offer = await rig.files.offerToDevice('phone', source);
    const download = (await rig.files.handleLink('phone', 'file.pull', { offerId: offer.offerId, chunkSize: MIB })) as Ticket;
    await rig.stop();

    rewriteRecord(home, upload.transferId, (record) => {
      record.receiveDir = 'Received';
      record.partFile = path.join('Received', PARTIAL_DIR, `${upload.transferId}.part`);
    });
    rewriteRecord(home, download.transferId, (record) => delete record.sourceIdentity);
    rig = await startRig(PORTS.records, { home });
    assert.equal(rig.logs.filter((line) => line.includes('dropped an unreadable transfer record')).length, 2, rig.logs.join('\n'));
    assert.equal(fs.existsSync(path.join(home, 'transfers', `${upload.transferId}.json`)), false);
  });
});

describe('clean-up', () => {
  it('deletes only week-old .part files named like a transfer', async () => {
    const receiveDir = scratchDir('clean');
    const folder = path.join(receiveDir, PARTIAL_DIR);
    fs.mkdirSync(folder, { mode: 0o700 });
    const ours = path.join(folder, `${crypto.randomBytes(16).toString('hex')}.part`);
    const theirs = path.join(folder, 'movie.mkv.part');
    const old = new Date(Date.now() - STALE_PART_MS - 60_000);
    for (const file of [ours, theirs]) {
      fs.writeFileSync(file, 'x');
      fs.utimesSync(file, old, old);
    }
    assert.equal(await removeStaleParts(receiveDir, Date.now(), new Set()), 1);
    assert.equal(fs.existsSync(ours), false);
    assert.equal(fs.existsSync(theirs), true);
  });
});

describe('Windows console names', () => {
  it('CONIN$ and CONOUT$ are made harmless like CON', () => {
    assert.equal(sanitizeName('CONIN$'), '_CONIN$');
    assert.equal(sanitizeName('conout$.txt'), '_conout$.txt');
    assert.equal(sanitizeName('CONIN$x.txt'), 'CONIN$x.txt');
  });
});

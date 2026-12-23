// Reliability checks against the spike server, for both clients. Prints one line per check and exits 1 if any fail.
// Usage: node reliability.mjs [--clients kotlin,swift]
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { controlRequest, runClient, scratch, sleep, startServer, stopServer } from './lib.mjs';

const PORT = 47684;
const CONTROL_PORT = 47685;
const MIB = 1024 * 1024;
const FILE_MIB = 512;
const CHUNK_MIB = '16';
const PARALLEL = '4';
const CHUNKS_BEFORE_KILL = 4;
const RESTART_PAUSE_MS = 1500;

const { values } = parseArgs({ options: { clients: { type: 'string', default: 'kotlin,swift' } } });
const dir = path.join(scratch, 'reliability');
const home = path.join(dir, 'home');
const receiveDir = path.join(dir, 'recv');
const downloadDir = path.join(dir, 'dl');
const source = path.join(dir, 'source.bin');
const control = `http://127.0.0.1:${CONTROL_PORT}`;
const results = [];

fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(downloadDir, { recursive: true });
fs.writeFileSync(source, crypto.randomBytes(FILE_MIB * MIB));
const sourceSha = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');

const fileSha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const serve = (env = {}, extraArgs = []) => startServer({ home, receiveDir, port: PORT, controlPort: CONTROL_PORT, env, extraArgs });
const uploadArgs = (extra = []) => ['upload', '--file', source, '--chunk-mib', CHUNK_MIB, '--parallel', PARALLEL, '--control', control, ...extra];
const downloadArgs = () => ['download', '--source', source, '--dest', path.join(downloadDir, 'source.bin'), '--chunk-mib', CHUNK_MIB, '--parallel', PARALLEL, '--control', control];

function clearOutputs() {
  for (const folder of [receiveDir, downloadDir]) {
    for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
      if (!name.startsWith('.')) fs.rmSync(path.join(folder, name), { force: true });
    }
  }
}

function assertSaved(direction, reply) {
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const saved = path.join(direction === 'upload' ? receiveDir : downloadDir, reply.savedAs);
  assert.equal(fileSha(saved), sourceSha, 'the saved file differs from the source');
}

async function check(name, body) {
  clearOutputs();
  try {
    const detail = await body();
    results.push({ name, ok: true });
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.log(`FAIL ${name} — ${error.message}`);
  }
}

/** Chunks done so far: the server's record for an upload, the client's state file for a download. */
function doneChunks(direction, transferId) {
  const file = direction === 'upload' ? path.join(home, 'transfers', `${transferId}.json`) : path.join(downloadDir, 'source.bin.part.json');
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    return direction === 'upload' ? state.chunkSha256.filter(Boolean).length : Object.keys(state.chunks).length;
  } catch {
    return 0;
  }
}

/** Starts a client and calls `interrupt` once a few chunks are done. Resolves with the run and the transfer id. */
async function runAndInterrupt(client, direction, interrupt) {
  let transferId;
  const run = runClient(client, direction === 'upload' ? uploadArgs() : downloadArgs(), {
    onStderr: (text) => { transferId ??= /transfer ([0-9a-f]{32})/.exec(text)?.[1]; },
  });
  while (!transferId || doneChunks(direction, transferId) < CHUNKS_BEFORE_KILL) {
    if (run.child.exitCode !== null) throw new Error('the client finished before it could be interrupted');
    await sleep(5);
  }
  const chunksAtInterrupt = doneChunks(direction, transferId);
  await interrupt(run.child);
  return { result: await run.done, transferId, chunksAtInterrupt };
}

/** A raw HTTPS request to the transfer port that trusts only the spike's certificate (test harness only). */
function rawRequest(method, urlPath, token, body) {
  const ca = fs.readFileSync(path.join(home, 'transfer-tls-cert.pem'));
  return new Promise((resolve, reject) => {
    const request = https.request({ host: '127.0.0.1', port: PORT, method, path: urlPath, ca, checkServerIdentity: () => undefined,
      headers: { authorization: `Bearer ${token}`, 'content-length': body?.length ?? 0 } }, (response) => {
      let text = '';
      response.on('data', (data) => { text += data; });
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text || '{}') }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

for (const client of values.clients.split(',')) {
  for (const direction of ['upload', 'download']) {
    await check(`${client} ${direction}: connection dropped mid-chunk, retried in place`, async () => {
      const server = await serve({ FT_FAULT_DROP_CHUNK: '3' });
      try {
        const { reply } = await runClient(client, direction === 'upload' ? uploadArgs() : downloadArgs()).done;
        assertSaved(direction, reply);
        assert.ok(reply.retries >= 1, 'expected a retry');
        return `retries ${reply.retries}`;
      } finally { await stopServer(server); }
    });

    await check(`${client} ${direction}: client killed mid-transfer, resumed by a new run`, async () => {
      const server = await serve();
      try {
        const { result, transferId, chunksAtInterrupt } = await runAndInterrupt(client, direction, async (child) => child.kill('SIGKILL'));
        assert.equal(result.signal, 'SIGKILL');
        const resumeArgs = direction === 'upload' ? uploadArgs(['--transfer', transferId]) : downloadArgs();
        const { reply } = await runClient(client, resumeArgs).done;
        assertSaved(direction, reply);
        const total = FILE_MIB / Number(CHUNK_MIB);
        assert.ok(reply.chunksMoved <= total - chunksAtInterrupt, `the resumed run moved ${reply.chunksMoved} chunks`);
        return `${chunksAtInterrupt} of ${total} chunks done at the kill; the resumed run moved ${reply.chunksMoved}`;
      } finally { await stopServer(server); }
    });

    await check(`${client} ${direction}: server restarted mid-transfer, client carried on`, async () => {
      let server = await serve();
      try {
        const { result } = await runAndInterrupt(client, direction, async () => {
          await stopServer(server, 'SIGKILL');
          await sleep(RESTART_PAUSE_MS);
          server = await serve();
        });
        assertSaved(direction, result.reply);
        assert.ok(result.reply.tokenRenewals >= 1, 'expected a token renewal after the restart');
        return `retries ${result.reply.retries}, token renewals ${result.reply.tokenRenewals}`;
      } finally { await stopServer(server); }
    });

    await check(`${client} ${direction}: corrupted chunk detected and sent again`, async () => {
      const server = await serve({ FT_FAULT_CORRUPT_CHUNK: '2' });
      try {
        const { reply } = await runClient(client, direction === 'upload' ? uploadArgs() : downloadArgs()).done;
        assertSaved(direction, reply);
        assert.ok(reply.corruptChunks >= 1, 'expected the corrupt chunk to be counted');
        return `corrupt chunks caught ${reply.corruptChunks}`;
      } finally { await stopServer(server); }
    });
  }

  await check(`${client}: wrong pin refused, nothing sent`, async () => {
    const server = await serve();
    try {
      const wrongPin = crypto.randomBytes(32).toString('base64');
      const { reply, stderr } = await runClient(client, uploadArgs(['--pin', wrongPin])).done;
      assert.equal(reply.ok, false);
      assert.match(reply.error, /does not match the paired one/);
      const transferId = /transfer ([0-9a-f]{32})/.exec(stderr)[1];
      const record = JSON.parse(fs.readFileSync(path.join(home, 'transfers', `${transferId}.json`), 'utf8'));
      assert.ok(record.chunkSha256.every((sha) => sha === null), 'a chunk reached the server');
      return reply.error;
    } finally { await stopServer(server); }
  });

  await check(`${client}: name collision saved as "(1)"`, async () => {
    const server = await serve();
    try {
      const first = (await runClient(client, uploadArgs()).done).reply;
      const second = (await runClient(client, uploadArgs()).done).reply;
      assertSaved('upload', second);
      assert.deepEqual([first.savedAs, second.savedAs], ['source.bin', 'source (1).bin']);
      return `${first.savedAs}, then ${second.savedAs}`;
    } finally { await stopServer(server); }
  });
}

await check('expired token refused', async () => {
  const server = await serve({}, ['--token-idle-ms', '500']);
  try {
    const { body: offer } = await controlRequest(CONTROL_PORT, '/control/upload-offer', { deviceId: 'd1', name: 'a.bin', size: MIB, chunkSize: MIB });
    await sleep(700);
    const reply = await rawRequest('GET', `/ft/v1/transfers/${offer.transferId}`, offer.token);
    assert.deepEqual([reply.status, reply.body.error], [401, 'token_expired']);
    return `${reply.status} ${reply.body.error}`;
  } finally { await stopServer(server); }
});

await check('reused token refused after finish; token for another transfer refused', async () => {
  const server = await serve();
  try {
    const { body: offer } = await controlRequest(CONTROL_PORT, '/control/upload-offer', { deviceId: 'd1', name: 'a.bin', size: MIB, chunkSize: MIB });
    const { body: other } = await controlRequest(CONTROL_PORT, '/control/upload-offer', { deviceId: 'd1', name: 'b.bin', size: MIB, chunkSize: MIB });
    const chunk = crypto.randomBytes(MIB);
    const cross = await rawRequest('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, other.token, chunk);
    assert.deepEqual([cross.status, cross.body.error], [401, 'token_wrong_transfer']);
    const put = await rawRequest('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, offer.token, chunk);
    assert.equal(put.status, 200);
    const manifest = Buffer.from(JSON.stringify({ sha256: [put.body.sha256] }));
    assert.equal((await rawRequest('POST', `/ft/v1/transfers/${offer.transferId}/finish`, offer.token, manifest)).status, 200);
    const reuse = await rawRequest('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, offer.token, chunk);
    assert.deepEqual([reuse.status, reuse.body.error], [401, 'token_used']);
    return `cross-transfer ${cross.body.error}, reuse ${reuse.body.error}`;
  } finally { await stopServer(server); }
});

await check('not enough space refused before any write', async () => {
  const server = await serve();
  try {
    const partial = path.join(receiveDir, '.authdeck-partial');
    const before = fs.existsSync(partial) ? fs.readdirSync(partial).length : 0;
    const reply = await controlRequest(CONTROL_PORT, '/control/upload-offer', { deviceId: 'd1', name: 'huge.bin', size: 2 ** 40 - 1, chunkSize: 16 * MIB });
    assert.deepEqual([reply.status, reply.body.error], [507, 'insufficient_space']);
    const after = fs.existsSync(partial) ? fs.readdirSync(partial).length : 0;
    assert.equal(after, before, 'a .part was created');
    return `${reply.status} ${reply.body.error}: needed ${(reply.body.needed / 2 ** 30).toFixed(0)} GiB, free ${(reply.body.free / 2 ** 30).toFixed(0)} GiB`;
  } finally { await stopServer(server); }
});

await check('a wrong-length or out-of-range chunk is refused', async () => {
  const server = await serve();
  try {
    const { body: offer } = await controlRequest(CONTROL_PORT, '/control/upload-offer', { deviceId: 'd1', name: 'a.bin', size: MIB + 10, chunkSize: MIB });
    const short = await rawRequest('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/1`, offer.token, Buffer.alloc(9));
    const beyond = await rawRequest('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/2`, offer.token, Buffer.alloc(10));
    assert.deepEqual([short.body.error, beyond.body.error], ['wrong_length', 'chunk_out_of_range']);
    return `${short.body.error}, ${beyond.body.error}`;
  } finally { await stopServer(server); }
});

fs.rmSync(dir, { recursive: true, force: true });
const failed = results.filter((result) => !result.ok).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;

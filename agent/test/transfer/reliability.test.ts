/**
 * The spike's reliability checks (spikes/file-transfer/scripts/reliability.mjs), run against the
 * real agent: startAgent in a child process on a temp home, driven by the spike's Kotlin (OkHttp)
 * and Swift (URLSession) clients. The clients speak the spike's plain-HTTP control port; here that
 * port is a shim in this process that turns each call into a real file.* request over the Noise
 * link, from a device paired by QR code, and a computer-side offer into agent.offerToDevice.
 *
 * It moves 512 MiB files many times, so it runs only when asked:
 *   AUTHDECK_FT_RELIABILITY=1 node --import tsx --test test/transfer/reliability.test.ts
 * after building the clients as docs/file-transfer.md "Running the spike" says. Files go under
 * <repo>/.t/ft-reliability and are deleted at the end.
 */
import assert from 'node:assert/strict';
import { fork, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loadConfig, updateConfig } from '../../src/config';
import { CERT_FILE } from '../../src/transfer/cert';
import { fromBase64Url } from '../../src/vault/bytes';
import { connectDevice, newDeviceKey, pairByQr, type LinkedDevice } from '../helpers/link';
import { TEST_PORTS } from './helpers';

const REPO = path.resolve(import.meta.dirname, '../../..');
const SPIKE = path.join(REPO, 'spikes/file-transfer');
const CLIENTS = {
  kotlin: path.join(SPIKE, 'kotlin-client/build/install/ft-kotlin-client/bin/ft-kotlin-client'),
  swift: path.join(SPIKE, 'swift-client/ftclient'),
} as const;
type Client = keyof typeof CLIENTS;
const JAVA_HOME = '/opt/homebrew/opt/openjdk@21';
const AGENT_PROCESS = path.join(import.meta.dirname, 'fixtures/agentProcess.ts');

const MIB = 1024 * 1024;
const FILE_MIB = 512;
const CHUNK_MIB = '16';
const PARALLEL = '4';
const TOTAL_CHUNKS = FILE_MIB / Number(CHUNK_MIB);
const CHUNKS_BEFORE_KILL = 4;
const RESTART_PAUSE_MS = 1500;
const DEVICE = 'phone';

const enabled = process.env.AUTHDECK_FT_RELIABILITY === '1';
const missing = Object.entries(CLIENTS).filter(([, file]) => !fs.existsSync(file)).map(([name]) => name);
const skip = !enabled ? 'set AUTHDECK_FT_RELIABILITY=1 to run (moves 512 MiB files)' : missing.length ? `build the ${missing.join(' and ')} client first (docs/file-transfer.md)` : false;

const scratch = path.join(REPO, '.t', 'ft-reliability');
const home = path.join(os.tmpdir(), `authdeck-ft-reliability-${process.pid}`);
const receiveDir = path.join(scratch, 'recv');
const downloadDir = path.join(scratch, 'dl');
const source = path.join(scratch, 'source.bin');
const control = `http://127.0.0.1:${TEST_PORTS.reliabilityControl}`;
let sourceSha = '';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const fileSha = async (file: string): Promise<string> => {
  const hash = crypto.createHash('sha256');
  for await (const piece of fs.createReadStream(file)) hash.update(piece as Buffer);
  return hash.digest('hex');
};

// The agent ------------------------------------------------------------------------------------

interface RunningAgentProcess {
  child: ChildProcess;
  ask: (message: Record<string, unknown>) => Promise<any>;
  log: string[];
}

let agent: RunningAgentProcess | null = null;
let agentKey: Uint8Array | null = null;
let pairSecret = '';
const deviceKey = newDeviceKey();
let device: LinkedDevice | null = null;
let paired = false;

async function startAgentProcess(faults: Record<string, string> = {}): Promise<RunningAgentProcess> {
  const child = fork(AGENT_PROCESS, [], {
    cwd: path.resolve(import.meta.dirname, '../..'),
    execArgv: ['--import', 'tsx'],
    env: { ...process.env, AUTHDECK_HOME: home, FT_LINK_PORT: String(TEST_PORTS.reliabilityLink), FT_TRANSFER_PORT: String(TEST_PORTS.reliabilityTransfer), ...faults },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const log: string[] = [];
  child.stdout!.on('data', (data: Buffer) => log.push(data.toString()));
  child.stderr!.on('data', (data: Buffer) => log.push(data.toString()));
  let nextId = 1;
  const waiting = new Map<number, (reply: unknown) => void>();
  const ready = new Promise<any>((resolve, reject) => {
    child.on('message', (message: any) => {
      if (message.type === 'ready') resolve(message);
      else waiting.get(message.id)?.(message);
    });
    child.once('exit', (code) => reject(new Error(`the agent exited (${code}): ${log.join('')}`)));
  });
  const hello = await ready;
  assert.equal(hello.transferPort, TEST_PORTS.reliabilityTransfer, `file transfer did not start: ${log.join('')}`);
  agentKey = fromBase64Url(hello.linkKey, 'link key');
  pairSecret = hello.pairSecret;
  const ask = (message: Record<string, unknown>) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      child.send({ ...message, id });
    });
  agent = { child, ask, log };
  device = null;
  return agent;
}

async function stopAgentProcess(signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  const running = agent;
  agent = null;
  device?.close();
  device = null;
  if (!running || running.child.exitCode !== null || running.child.signalCode !== null) return;
  const exited = new Promise((resolve) => running.child.once('exit', resolve));
  if (signal === 'SIGTERM') running.child.disconnect();
  else running.child.kill(signal);
  await exited;
}

/** The paired device's link, reconnecting (Noise IK) after an agent restart. */
async function linkedDevice(): Promise<LinkedDevice> {
  for (let attempt = 0; ; attempt++) {
    if (device && device.raw.socket.readyState === device.raw.socket.OPEN) return device;
    try {
      if (!paired) {
        device = await pairByQr(TEST_PORTS.reliabilityLink, agentKey!, pairSecret, deviceKey, { deviceId: DEVICE, deviceName: 'Reliability phone' });
        paired = true;
      } else device = await connectDevice(TEST_PORTS.reliabilityLink, deviceKey, agentKey!);
      return device;
    } catch (err) {
      if (attempt >= 50) throw err;
      await sleep(100);
    }
  }
}

// The control shim -----------------------------------------------------------------------------

/** The spike clients compare a base64 pin; the agent sends lowercase hex. */
const base64Pin = (hex: string) => Buffer.from(hex, 'hex').toString('base64');

function asSpikeTicket(result: any): Record<string, unknown> {
  return { ...result, spkiSha256: base64Pin(result.spkiSha256) };
}

async function linkCall(method: string, params: unknown): Promise<{ status: number; body: unknown }> {
  const reply = await (await linkedDevice()).request(method, params);
  if (!reply.ok) return { status: reply.error?.code === 'not_found' ? 404 : 400, body: { error: reply.error?.code, message: reply.error?.message } };
  if (reply.result.refused) return { status: 507, body: { error: reply.result.refused, needed: reply.result.needed, free: reply.result.free } };
  return { status: 200, body: asSpikeTicket(reply.result) };
}

/** Waits for the file.offered event with this offer id. */
async function offeredEvent(link: LinkedDevice, offerId: string): Promise<void> {
  for (let tries = 0; tries < 200; tries++) {
    if (link.events.some((e) => e.event === 'file.offered' && e.data.offerId === offerId)) return;
    await sleep(10);
  }
  throw new Error('no file.offered event');
}

async function shimRoute(route: string, body: any): Promise<{ status: number; body: unknown }> {
  if (route === 'POST /control/upload-offer') return linkCall('file.offer', { name: body.name, size: body.size, chunkSize: body.chunkSize });
  if (route === 'POST /control/token') return linkCall('file.token', { transferId: body.transferId });
  if (route === 'POST /control/download-offer') {
    const link = await linkedDevice();
    const reply = await agent!.ask({ type: 'offer', deviceId: DEVICE, path: body.path });
    if (reply.error) return { status: 400, body: { error: 'offer_failed', message: reply.error } };
    await offeredEvent(link, reply.offer.offerId);
    return linkCall('file.pull', { offerId: reply.offer.offerId, chunkSize: body.chunkSize });
  }
  return { status: 404, body: { error: 'not_found' } };
}

const shim = http.createServer((req, res) => {
  const pieces: Buffer[] = [];
  req.on('data', (piece: Buffer) => pieces.push(piece));
  req.on('end', () => {
    const body = pieces.length ? JSON.parse(Buffer.concat(pieces).toString('utf8')) : {};
    shimRoute(`${req.method} ${req.url}`, body).then(
      ({ status, body: reply }) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(reply)),
      (err: Error) => res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'shim', message: err.message })),
    );
  });
});

// The clients ----------------------------------------------------------------------------------

interface ClientRun {
  child: ChildProcess;
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null; reply: any; stderr: string }>;
}

function runClient(client: Client, args: string[], onStderr?: (text: string) => void): ClientRun {
  const child = spawn(CLIENTS[client], args, { env: { ...process.env, JAVA_HOME }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (data: Buffer) => (stdout += data));
  child.stderr.on('data', (data: Buffer) => {
    stderr += data;
    onStderr?.(data.toString());
  });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; reply: any; stderr: string }>((resolve) =>
    child.on('exit', (code, signal) => {
      const line = stdout.trim().split('\n').filter(Boolean).pop() ?? '{}';
      let reply: unknown;
      try {
        reply = JSON.parse(line);
      } catch {
        reply = { ok: false, raw: line };
      }
      resolve({ code, signal, reply, stderr });
    }),
  );
  return { child, done };
}

const uploadArgs = (extra: string[] = []) => ['upload', '--file', source, '--chunk-mib', CHUNK_MIB, '--parallel', PARALLEL, '--control', control, ...extra];
const downloadArgs = () => ['download', '--source', source, '--dest', path.join(downloadDir, 'source.bin'), '--chunk-mib', CHUNK_MIB, '--parallel', PARALLEL, '--control', control];
const argsFor = (direction: Direction) => (direction === 'upload' ? uploadArgs() : downloadArgs());
type Direction = 'upload' | 'download';

function clearOutputs(): void {
  for (const folder of [receiveDir, downloadDir]) {
    for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
      if (!name.startsWith('.')) fs.rmSync(path.join(folder, name), { force: true });
    }
  }
}

async function assertSaved(direction: Direction, reply: any): Promise<void> {
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const saved = path.join(direction === 'upload' ? receiveDir : downloadDir, reply.savedAs);
  assert.equal(await fileSha(saved), sourceSha, 'the saved file differs from the source');
}

/** Chunks done so far: the agent's record for an upload, the client's state file for a download. */
function doneChunks(direction: Direction, transferId: string): number {
  const file = direction === 'upload' ? path.join(home, 'transfers', `${transferId}.json`) : path.join(downloadDir, 'source.bin.part.json');
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    return direction === 'upload' ? state.chunkSha256.filter(Boolean).length : Object.keys(state.chunks).length;
  } catch {
    return 0;
  }
}

/** Starts a client and calls `interrupt` once a few chunks are done. */
async function runAndInterrupt(client: Client, direction: Direction, interrupt: (child: ChildProcess) => Promise<void>) {
  let transferId: string | undefined;
  const run = runClient(client, argsFor(direction), (text) => (transferId ??= /transfer ([0-9a-f]{32})/.exec(text)?.[1]));
  while (!transferId || doneChunks(direction, transferId) < CHUNKS_BEFORE_KILL) {
    if (run.child.exitCode !== null) throw new Error('the client finished before it could be interrupted');
    await sleep(5);
  }
  const chunksAtInterrupt = doneChunks(direction, transferId);
  await interrupt(run.child);
  return { result: await run.done, transferId, chunksAtInterrupt };
}

/** A raw HTTPS request to the transfer port that trusts only the agent's certificate. */
function rawRequest(method: string, urlPath: string, token: string, body?: Buffer): Promise<{ status: number; body: any }> {
  const ca = fs.readFileSync(path.join(home, CERT_FILE));
  return new Promise((resolve, reject) => {
    const request = https.request(
      { host: '127.0.0.1', port: TEST_PORTS.reliabilityTransfer, method, path: urlPath, ca, checkServerIdentity: () => undefined, agent: false, headers: { authorization: `Bearer ${token}`, 'content-length': body?.length ?? 0 } },
      (response) => {
        let text = '';
        response.on('data', (data) => (text += data));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: JSON.parse(text || '{}') }));
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

async function offerOverLink(params: Record<string, unknown>): Promise<any> {
  const reply = await (await linkedDevice()).request('file.offer', params);
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.result;
}

// The checks -----------------------------------------------------------------------------------

describe('file transfer reliability against the real agent', { skip }, () => {
  before(async () => {
    fs.rmSync(scratch, { recursive: true, force: true });
    fs.mkdirSync(downloadDir, { recursive: true });
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    loadConfig(home);
    updateConfig(home, (config) => (config.receiveDir = receiveDir));
    const out = fs.createWriteStream(source);
    for (let i = 0; i < FILE_MIB; i++) if (!out.write(crypto.randomBytes(MIB))) await new Promise((resolve) => out.once('drain', resolve));
    await new Promise((resolve) => out.end(resolve));
    sourceSha = await fileSha(source);
    await new Promise<void>((resolve) => shim.listen(TEST_PORTS.reliabilityControl, '127.0.0.1', resolve));
  });

  after(async () => {
    await stopAgentProcess();
    shim.close();
    fs.rmSync(scratch, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  for (const client of Object.keys(CLIENTS) as Client[]) {
    for (const direction of ['upload', 'download'] as const) {
      it(`${client} ${direction}: connection dropped mid-chunk, retried in place`, async () => {
        clearOutputs();
        await startAgentProcess({ FT_FAULT_DROP_CHUNK: '3' });
        try {
          const { reply } = await runClient(client, argsFor(direction)).done;
          await assertSaved(direction, reply);
          assert.ok(reply.retries >= 1, 'expected a retry');
        } finally {
          await stopAgentProcess();
        }
      });

      it(`${client} ${direction}: client killed mid-transfer, resumed by a new run`, async () => {
        clearOutputs();
        await startAgentProcess();
        try {
          const { result, transferId, chunksAtInterrupt } = await runAndInterrupt(client, direction, async (child) => void child.kill('SIGKILL'));
          assert.equal(result.signal, 'SIGKILL');
          const { reply } = await runClient(client, direction === 'upload' ? uploadArgs(['--transfer', transferId]) : downloadArgs()).done;
          await assertSaved(direction, reply);
          assert.ok(reply.chunksMoved <= TOTAL_CHUNKS - chunksAtInterrupt, `the resumed run moved ${reply.chunksMoved} chunks after ${chunksAtInterrupt} were done`);
        } finally {
          await stopAgentProcess();
        }
      });

      it(`${client} ${direction}: agent killed and restarted mid-transfer, client carried on`, async () => {
        clearOutputs();
        await startAgentProcess();
        try {
          const { result } = await runAndInterrupt(client, direction, async () => {
            await stopAgentProcess('SIGKILL');
            await sleep(RESTART_PAUSE_MS);
            await startAgentProcess();
          });
          await assertSaved(direction, result.reply);
          assert.ok(result.reply.tokenRenewals >= 1, 'expected a token renewal after the restart');
        } finally {
          await stopAgentProcess();
        }
      });

      it(`${client} ${direction}: corrupted chunk detected and sent again`, async () => {
        clearOutputs();
        await startAgentProcess({ FT_FAULT_CORRUPT_CHUNK: '2' });
        try {
          const { reply } = await runClient(client, argsFor(direction)).done;
          await assertSaved(direction, reply);
          assert.ok(reply.corruptChunks >= 1, 'expected the corrupt chunk to be counted');
        } finally {
          await stopAgentProcess();
        }
      });
    }

    it(`${client}: wrong pin refused, nothing sent`, async () => {
      clearOutputs();
      await startAgentProcess();
      try {
        const wrongPin = crypto.randomBytes(32).toString('base64');
        const { reply, stderr } = await runClient(client, uploadArgs(['--pin', wrongPin])).done;
        assert.equal(reply.ok, false);
        assert.match(reply.error, /does not match the paired one/);
        const transferId = /transfer ([0-9a-f]{32})/.exec(stderr)![1];
        const record = JSON.parse(fs.readFileSync(path.join(home, 'transfers', `${transferId}.json`), 'utf8'));
        assert.ok(record.chunkSha256.every((sha: string | null) => sha === null), 'a chunk reached the agent');
        await (await linkedDevice()).request('file.cancel', { transferId });
      } finally {
        await stopAgentProcess();
      }
    });

    it(`${client}: name collision saved as "(1)"`, async () => {
      clearOutputs();
      await startAgentProcess();
      try {
        const first = (await runClient(client, uploadArgs()).done).reply;
        const second = (await runClient(client, uploadArgs()).done).reply;
        await assertSaved('upload', second);
        assert.deepEqual([first.savedAs, second.savedAs], ['source.bin', 'source (1).bin']);
      } finally {
        await stopAgentProcess();
      }
    });
  }

  it('reused token refused after finish; another transfer\'s token refused', async () => {
    await startAgentProcess();
    try {
      const offer = await offerOverLink({ name: 'a.bin', size: MIB, chunkSize: MIB });
      const other = await offerOverLink({ name: 'b.bin', size: MIB, chunkSize: MIB });
      const chunk = crypto.randomBytes(MIB);
      const cross = await rawRequest('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, other.token, chunk);
      assert.deepEqual([cross.status, cross.body.error], [401, 'token_wrong_transfer']);
      const put = await rawRequest('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, offer.token, chunk);
      assert.equal(put.status, 200);
      const manifest = Buffer.from(JSON.stringify({ sha256: [put.body.sha256] }));
      assert.equal((await rawRequest('POST', `/ft/v1/transfers/${offer.transferId}/finish`, offer.token, manifest)).status, 200);
      const reuse = await rawRequest('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/0`, offer.token, chunk);
      assert.deepEqual([reuse.status, reuse.body.error], [401, 'token_used']);
      await (await linkedDevice()).request('file.cancel', { transferId: other.transferId });
    } finally {
      await stopAgentProcess();
    }
  });

  it('not enough space refused before any write', async () => {
    await startAgentProcess();
    try {
      const partial = path.join(receiveDir, '.authdeck-partial');
      const before = fs.existsSync(partial) ? fs.readdirSync(partial).length : 0;
      const reply = await offerOverLink({ name: 'huge.bin', size: 2 ** 40 - 1, chunkSize: 16 * MIB });
      assert.equal(reply.refused, 'insufficient_space');
      assert.ok(reply.needed > reply.free);
      assert.equal(fs.existsSync(partial) ? fs.readdirSync(partial).length : 0, before, 'a .part was created');
    } finally {
      await stopAgentProcess();
    }
  });

  it('a wrong-length or out-of-range chunk is refused', async () => {
    await startAgentProcess();
    try {
      const offer = await offerOverLink({ name: 'a.bin', size: MIB + 10, chunkSize: MIB });
      const short = await rawRequest('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/1`, offer.token, Buffer.alloc(9));
      const beyond = await rawRequest('PUT', `/ft/v1/transfers/${offer.transferId}/chunks/2`, offer.token, Buffer.alloc(10));
      assert.deepEqual([short.body.error, beyond.body.error], ['wrong_length', 'chunk_out_of_range']);
      await (await linkedDevice()).request('file.cancel', { transferId: offer.transferId });
    } finally {
      await stopAgentProcess();
    }
  });

  it('unpairing mid-upload stops the client and deletes the .part', async () => {
    clearOutputs();
    await startAgentProcess();
    try {
      const { result, transferId } = await runAndInterrupt('swift', 'upload', async () => {
        await agent!.ask({ type: 'revoke', deviceId: DEVICE });
      });
      assert.equal(result.reply.ok, false, JSON.stringify(result.reply));
      assert.match(result.reply.error, /403|device_mismatch|no longer paired/, 'stopped by the refusal, not by running out of retries');
      assert.equal(fs.existsSync(path.join(receiveDir, '.authdeck-partial', `${transferId}.part`)), false);
      assert.equal(fs.existsSync(path.join(home, 'transfers', `${transferId}.json`)), false);
      assert.deepEqual(fs.readdirSync(receiveDir).filter((name) => !name.startsWith('.')), []);
    } finally {
      await stopAgentProcess();
    }
  });
});

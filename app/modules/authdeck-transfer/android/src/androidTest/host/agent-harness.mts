/**
 * The agent the instrumented tests talk to: the spike's transfer routes and control stand-in
 * (spikes/file-transfer/server), on 127.0.0.1 only, which the emulator reaches as 10.0.2.2.
 *
 *   node agent-harness.mts --dir <scratch dir> [--port 47700] [--control-port 47701]
 *
 * Next to the spike's /control routes it adds test-only ones:
 *   POST /harness/source { size }      -> { path, name, sha256 }  a random file to download
 *   GET  /harness/received?name=<name> -> { sha256, size }        a file an upload placed
 *   GET  /harness/puts?id=<transferId> -> { puts }                chunk PUTs that reached the routes
 * Ports are 47700-47749 so a real agent (47474/47475) and the spike's own scripts never clash.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadOrCreateIdentity } from '../../../../../../../spikes/file-transfer/server/cert.ts';
import { controlHandler } from '../../../../../../../spikes/file-transfer/server/control.ts';
import { transferHandler } from '../../../../../../../spikes/file-transfer/server/routes.ts';
import { DEFAULT_IDLE_MS, DEFAULT_LIFETIME_MS, TokenStore } from '../../../../../../../spikes/file-transfer/server/tokens.ts';
import { TransferStore } from '../../../../../../../spikes/file-transfer/server/transfers.ts';

const LOOPBACK = '127.0.0.1';
const PORTS = { first: 47700, last: 47749 };
const PUT_CHUNK = /^\/ft\/v1\/transfers\/([0-9a-f]{32})\/chunks\/\d+$/;
const MIB = 1024 * 1024;

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    port: { type: 'string', default: '47700' },
    'control-port': { type: 'string', default: '47701' },
  },
});
if (!values.dir) throw new Error('Pass --dir <scratch dir>; never ~/.authdeck.');

function harnessPort(raw: string): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < PORTS.first || port > PORTS.last) throw new Error(`Ports must be ${PORTS.first}-${PORTS.last}, not ${raw}.`);
  return port;
}

const dir = path.resolve(values.dir);
const home = path.join(dir, 'home');
const receiveDir = path.join(dir, 'received');
const sourcesDir = path.join(dir, 'sources');
for (const folder of [home, receiveDir, sourcesDir]) fs.mkdirSync(folder, { recursive: true });
const port = harnessPort(values.port);
const controlPort = harnessPort(values['control-port']);
const log = (line: string): void => console.log(`${new Date().toISOString()} ${line}`);

const identity = loadOrCreateIdentity(home);
const tokens = new TokenStore({ idleMs: DEFAULT_IDLE_MS, lifetimeMs: DEFAULT_LIFETIME_MS });
const transfers = new TransferStore(home);
const putsByTransfer = new Map<string, number>();

const routes = transferHandler({ tokens, transfers, faults: {}, log });
const transferServer = https.createServer(
  { key: identity.keyPem, cert: identity.certPem, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' },
  (req, res) => {
    const put = req.method === 'PUT' ? PUT_CHUNK.exec(req.url ?? '') : null;
    if (put) putsByTransfer.set(put[1], (putsByTransfer.get(put[1]) ?? 0) + 1);
    routes(req, res);
  },
);

function sha256File(file: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(4 * MIB);
  for (let read; (read = fs.readSync(fd, buffer)) > 0; ) hash.update(buffer.subarray(0, read));
  fs.closeSync(fd);
  return hash.digest('hex');
}

function makeSource(size: number): Record<string, unknown> {
  const name = `source-${crypto.randomBytes(4).toString('hex')}.bin`;
  const file = path.join(sourcesDir, name);
  const fd = fs.openSync(file, 'w');
  for (let written = 0; written < size; ) {
    const piece = crypto.randomBytes(Math.min(4 * MIB, size - written));
    fs.writeSync(fd, piece);
    written += piece.length;
  }
  fs.closeSync(fd);
  return { path: file, name, sha256: sha256File(file) };
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const pieces: Buffer[] = [];
  for await (const piece of req as AsyncIterable<Buffer>) pieces.push(piece);
  return JSON.parse(Buffer.concat(pieces).toString('utf8')) as Record<string, unknown>;
}

const control = controlHandler({ tokens, transfers, receiveDir, transferPort: port, spkiSha256: identity.spkiSha256, log });
const controlServer = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://harness');
  if (req.method === 'POST' && url.pathname === '/harness/source') {
    readJson(req).then((body) => sendJson(res, 200, makeSource(Number(body.size)))).catch((error: Error) => sendJson(res, 500, { error: error.message }));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/harness/received') {
    const file = path.join(receiveDir, path.basename(url.searchParams.get('name') ?? ''));
    if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'not_found' });
    return sendJson(res, 200, { sha256: sha256File(file), size: fs.statSync(file).size });
  }
  if (req.method === 'GET' && url.pathname === '/harness/puts') {
    return sendJson(res, 200, { puts: putsByTransfer.get(url.searchParams.get('id') ?? '') ?? 0 });
  }
  control(req, res);
});

transferServer.listen(port, LOOPBACK, () => log(`transfer port https://${LOOPBACK}:${port}`));
controlServer.listen(controlPort, LOOPBACK, () => log(`control port http://${LOOPBACK}:${controlPort}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));

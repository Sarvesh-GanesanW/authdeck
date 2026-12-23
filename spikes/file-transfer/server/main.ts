/**
 * Spike file-transfer server. Listens on 127.0.0.1 only:
 *   --port          HTTPS transfer port (TLS 1.3, pinned self-signed P-256 certificate)
 *   --control-port  plain HTTP stand-in for the Noise link (see control.ts)
 * Faults for the reliability tests come from FT_FAULT_CORRUPT_CHUNK and FT_FAULT_DROP_CHUNK.
 */
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadOrCreateIdentity } from './cert.ts';
import { controlHandler } from './control.ts';
import { type Faults, transferHandler } from './routes.ts';
import { DEFAULT_IDLE_MS, DEFAULT_LIFETIME_MS, TokenStore } from './tokens.ts';
import { TransferStore } from './transfers.ts';

const LOOPBACK = '127.0.0.1';
const SPIKE_PORTS = { first: 47680, last: 47689 };
const TOKEN_SWEEP_MS = 60 * 1000;

function spikePort(raw: string, flag: string): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < SPIKE_PORTS.first || port > SPIKE_PORTS.last) {
    throw new Error(`${flag} must be ${SPIKE_PORTS.first}–${SPIKE_PORTS.last} in this spike, not ${raw}.`);
  }
  return port;
}

function faultsFromEnv(env: NodeJS.ProcessEnv): Faults {
  const faults: Faults = {};
  if (env.FT_FAULT_CORRUPT_CHUNK) faults.corruptChunk = Number(env.FT_FAULT_CORRUPT_CHUNK);
  if (env.FT_FAULT_DROP_CHUNK) faults.dropChunk = Number(env.FT_FAULT_DROP_CHUNK);
  return faults;
}

const { values } = parseArgs({
  options: {
    home: { type: 'string' },
    'receive-dir': { type: 'string' },
    port: { type: 'string', default: '47680' },
    'control-port': { type: 'string', default: '47681' },
    'token-idle-ms': { type: 'string', default: String(DEFAULT_IDLE_MS) },
  },
});
if (!values.home || !values['receive-dir']) throw new Error('Pass --home <dir> and --receive-dir <dir> (never ~/.authdeck).');

const home = path.resolve(values.home);
const receiveDir = path.resolve(values['receive-dir']);
const port = spikePort(values.port, '--port');
const controlPort = spikePort(values['control-port'], '--control-port');
const log = (line: string): void => console.log(`${new Date().toISOString()} ${line}`);

const identity = loadOrCreateIdentity(home);
const tokens = new TokenStore({ idleMs: Number(values['token-idle-ms']), lifetimeMs: DEFAULT_LIFETIME_MS });
const transfers = new TransferStore(home);
const faults = faultsFromEnv(process.env);

const transferServer = https.createServer(
  { key: identity.keyPem, cert: identity.certPem, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' },
  transferHandler({ tokens, transfers, faults, log }),
);
const controlServer = http.createServer(controlHandler({ tokens, transfers, receiveDir, transferPort: port, spkiSha256: identity.spkiSha256, log }));

transferServer.listen(port, LOOPBACK, () => log(`transfer port https://${LOOPBACK}:${port} pin sha256/${identity.spkiSha256}`));
controlServer.listen(controlPort, LOOPBACK, () => log(`control port http://${LOOPBACK}:${controlPort}`));
setInterval(() => tokens.sweep(), TOKEN_SWEEP_MS).unref();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));

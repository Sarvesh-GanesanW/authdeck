// Runs the spike's file-transfer server (spikes/file-transfer/server) for the iOS integration
// tests, on 127.0.0.1 ports 47710–47789, apart from the spike's own scripts (47680–47689) and the
// real agent (47474/47475). Same handlers as the spike's main.ts; only the port range differs, and
// two misbehaving routes are added for the client's defences:
//   GET /ft/v1/transfers/:id/redirect-probe   -> 302 to the transfer's status route
//   GET /ft/v1/transfers/:id/big-error-probe  -> 400 with a 1 MiB body
// Usage: node serve-spike.mjs --home <dir> --receive-dir <dir> [--port 47710] [--control-port 47711]
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, '../../../../../../spikes/file-transfer/server');
const { loadOrCreateIdentity } = await import(path.join(serverDir, 'cert.ts'));
const { controlHandler } = await import(path.join(serverDir, 'control.ts'));
const { transferHandler } = await import(path.join(serverDir, 'routes.ts'));
const { DEFAULT_IDLE_MS, DEFAULT_LIFETIME_MS, TokenStore } = await import(path.join(serverDir, 'tokens.ts'));
const { TransferStore } = await import(path.join(serverDir, 'transfers.ts'));

const LOOPBACK = '127.0.0.1';
const TEST_PORTS = { first: 47710, last: 47789 };

function testPort(raw, flag) {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < TEST_PORTS.first || port > TEST_PORTS.last) {
    throw new Error(`${flag} must be ${TEST_PORTS.first}–${TEST_PORTS.last}, not ${raw}.`);
  }
  return port;
}

const { values } = parseArgs({
  options: {
    home: { type: 'string' },
    'receive-dir': { type: 'string' },
    port: { type: 'string', default: '47710' },
    'control-port': { type: 'string', default: '47711' },
  },
});
if (!values.home || !values['receive-dir']) throw new Error('Pass --home <dir> and --receive-dir <dir> (never ~/.authdeck).');

const home = path.resolve(values.home);
const receiveDir = path.resolve(values['receive-dir']);
const port = testPort(values.port, '--port');
const controlPort = testPort(values['control-port'], '--control-port');
const log = (line) => console.log(`${new Date().toISOString()} ${line}`);

const identity = loadOrCreateIdentity(home);
const tokens = new TokenStore({ idleMs: DEFAULT_IDLE_MS, lifetimeMs: DEFAULT_LIFETIME_MS });
const transfers = new TransferStore(home);
const pinHex = Buffer.from(identity.spkiSha256, 'base64').toString('hex');
const PROBE = /^\/ft\/v1\/transfers\/([0-9a-f]{32})\/(redirect-probe|big-error-probe)$/;
const BIG_ERROR_BYTES = 1024 * 1024;

/** The spike's routes, with the probes in front of them. */
function withProbes(handler) {
  return (request, response) => {
    const probe = PROBE.exec(request.url ?? '');
    if (!probe) return handler(request, response);
    log(`probe ${probe[2]}`);
    if (probe[2] === 'redirect-probe') {
      response.writeHead(302, { location: `/ft/v1/transfers/${probe[1]}` });
      return response.end();
    }
    response.writeHead(400, { 'content-type': 'application/json', 'content-length': BIG_ERROR_BYTES });
    return response.end(Buffer.alloc(BIG_ERROR_BYTES, 0x78));
  };
}

https
  .createServer({ key: identity.keyPem, cert: identity.certPem, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' }, withProbes(transferHandler({ tokens, transfers, faults: {}, log })))
  .listen(port, LOOPBACK, () => log(`transfer port https://${LOOPBACK}:${port} pin ${pinHex}`));
http
  .createServer(controlHandler({ tokens, transfers, receiveDir, transferPort: port, spkiSha256: identity.spkiSha256, log }))
  .listen(controlPort, LOOPBACK, () => log(`control port http://${LOOPBACK}:${controlPort}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));

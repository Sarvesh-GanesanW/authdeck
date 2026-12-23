// Loopback throughput: a random file (default 2 GiB) up and down, both clients, chunk size × parallelism.
// Usage: node bench.mjs [--size-mib 2048] [--clients kotlin,swift] [--chunks 4,16,32] [--parallel 1,2,4,8]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runClient, scratch, serverCpuMs, spikeDir, startServer, stopServer } from './lib.mjs';

const PORT = 47682;
const CONTROL_PORT = 47683;
const MIB = 1024 * 1024;

const { values } = parseArgs({ options: {
  'size-mib': { type: 'string', default: '2048' },
  clients: { type: 'string', default: 'kotlin,swift' },
  chunks: { type: 'string', default: '4,16,32' },
  parallel: { type: 'string', default: '1,2,4,8' },
  out: { type: 'string', default: path.join(spikeDir, 'results/bench.json') },
} });
const list = (text) => text.split(',').map((item) => item.trim());

function makeRandomFile(file, sizeMib) {
  if (fs.existsSync(file) && fs.statSync(file).size === sizeMib * MIB) return;
  const fd = fs.openSync(file, 'w');
  for (let written = 0; written < sizeMib; written++) fs.writeSync(fd, crypto.randomBytes(MIB));
  fs.closeSync(fd);
}

const benchDir = path.join(scratch, 'bench');
const source = path.join(benchDir, 'random.bin');
const receiveDir = path.join(benchDir, 'recv');
const downloadDir = path.join(benchDir, 'dl');
fs.mkdirSync(downloadDir, { recursive: true });
makeRandomFile(source, Number(values['size-mib']));

const server = await startServer({ home: path.join(benchDir, 'home'), receiveDir, port: PORT, controlPort: CONTROL_PORT });
const results = [];
try {
  for (const client of list(values.clients)) {
    for (const chunkMib of list(values.chunks)) {
      for (const parallel of list(values.parallel)) {
        for (const direction of ['upload', 'download']) {
          const dest = path.join(downloadDir, 'random.bin');
          const args = direction === 'upload'
            ? ['upload', '--file', source]
            : ['download', '--source', source, '--dest', dest];
          args.push('--chunk-mib', chunkMib, '--parallel', parallel, '--control', `http://127.0.0.1:${CONTROL_PORT}`);
          const cpuBefore = await serverCpuMs(CONTROL_PORT);
          const { reply } = await runClient(client, args).done;
          const serverCpu = (await serverCpuMs(CONTROL_PORT)) - cpuBefore;
          if (!reply.ok) throw new Error(`${client} ${direction} ${chunkMib}/${parallel}: ${JSON.stringify(reply)}`);
          const row = { client, direction, chunkMib: Number(chunkMib), parallel: Number(parallel), mbPerSecond: Math.round(reply.mbPerSecond),
            wallMs: reply.wallMs, clientCpuPct: Math.round((reply.cpuMs / reply.wallMs) * 100), serverCpuPct: Math.round((serverCpu / reply.wallMs) * 100), retries: reply.retries };
          results.push(row);
          console.log(JSON.stringify(row));
          fs.rmSync(direction === 'upload' ? path.join(receiveDir, reply.savedAs) : path.join(downloadDir, reply.savedAs), { force: true });
        }
      }
    }
  }
} finally {
  await stopServer(server);
}
fs.mkdirSync(path.dirname(values.out), { recursive: true });
fs.writeFileSync(values.out, JSON.stringify(results, null, 2) + '\n');

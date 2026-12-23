// Prints results/bench.json as the Markdown table in docs/file-transfer.md.
import fs from 'node:fs';
import path from 'node:path';
import { spikeDir } from './lib.mjs';

const rows = JSON.parse(fs.readFileSync(process.argv[2] ?? path.join(spikeDir, 'results/bench.json'), 'utf8'));
const columns = [['kotlin', 'upload'], ['kotlin', 'download'], ['swift', 'upload'], ['swift', 'download']];
const keys = [...new Set(rows.map((row) => `${row.chunkMib}|${row.parallel}`))];
const cell = (client, direction, chunkMib, parallel) => {
  const row = rows.find((r) => r.client === client && r.direction === direction && r.chunkMib === chunkMib && r.parallel === parallel);
  return row ? `${row.mbPerSecond} (${row.clientCpuPct} / ${row.serverCpuPct})` : '—';
};
console.log('| Chunk | Conns | Kotlin ↑ | Kotlin ↓ | Swift ↑ | Swift ↓ |');
console.log('|---:|---:|---:|---:|---:|---:|');
for (const key of keys) {
  const [chunkMib, parallel] = key.split('|').map(Number);
  console.log(`| ${chunkMib} MiB | ${parallel} | ${columns.map(([c, d]) => cell(c, d, chunkMib, parallel)).join(' | ')} |`);
}

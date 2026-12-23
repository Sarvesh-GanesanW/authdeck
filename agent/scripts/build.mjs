// Bundles each binary and its dependencies into one file: dist/authdeck-agent.cjs (the agent)
// and dist/authdeck.cjs (the `authdeck env` command that ships with it). The licences of what is
// bundled lie beside them.
import { build } from 'esbuild';
import { chmodSync, copyFileSync } from 'node:fs';

import { builds } from './binaries.mjs';

for (const options of builds) {
  await build({ ...options, logLevel: 'warning' });
  chmodSync(options.outfile, 0o755);
  console.log(`built ${options.outfile}`);
}
copyFileSync('THIRD-PARTY-LICENCES.txt', 'dist/THIRD-PARTY-LICENCES.txt');

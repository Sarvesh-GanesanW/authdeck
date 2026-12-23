// What the agent's build makes. The licence script (scripts/licences.mjs) reads this too, so what it
// names is what is bundled.
const binaries = [
  { entry: 'src/cli.ts', outfile: 'dist/authdeck-agent.cjs' },
  { entry: 'src/envcli/main.ts', outfile: 'dist/authdeck.cjs' },
];

export const builds = binaries.map(({ entry, outfile }) => ({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  banner: { js: '#!/usr/bin/env node' },
  legalComments: 'none',
}));

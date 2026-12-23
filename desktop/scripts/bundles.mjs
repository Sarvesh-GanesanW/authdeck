// What esbuild makes of the desktop program. The licence script (scripts/licences.mjs) reads this too,
// so what it names is what is bundled.
const common = { bundle: true, legalComments: 'none', logLevel: 'warning', sourcemap: false };
const node = { ...common, platform: 'node', format: 'cjs', target: 'node22' };

export const builds = (outdir) => [
  { ...node, entryPoints: ['src/main/start.ts'], outfile: `${outdir}/main.cjs`, external: ['electron'] },
  { ...node, entryPoints: ['src/preload/preload.ts'], outfile: `${outdir}/preload.cjs`, external: ['electron'] },
  { ...node, entryPoints: ['src/preload/deckPreload.ts'], outfile: `${outdir}/deckPreload.cjs`, external: ['electron'] },
  { ...common, entryPoints: ['src/renderer/renderer.ts'], outfile: `${outdir}/renderer/renderer.js`, platform: 'browser', format: 'iife', target: 'chrome140' },
  // Bundled inside app.asar beside out/main.cjs and loaded lazily by src/main/cliMode.ts.
  { ...node, entryPoints: ['../agent/src/envcli/main.ts'], outfile: `${outdir}/authdeck.cjs` },
];

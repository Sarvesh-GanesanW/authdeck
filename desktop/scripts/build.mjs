// Bundles the main process (with the agent), the preload scripts, the renderer and the `authdeck`
// command (out/cli, shipped as resources/cli: see extraResources) into out/, and exports the app's
// web build into out/deck for the computer deck window (served from authdeck-deck://app).
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';

const outdir = 'out';
rmSync(outdir, { recursive: true, force: true });

const common = { bundle: true, legalComments: 'none', logLevel: 'warning', sourcemap: false };
await Promise.all([
  build({ ...common, entryPoints: ['src/main/start.ts'], outfile: `${outdir}/main.cjs`, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: `${outdir}/preload.cjs`, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/deckPreload.ts'], outfile: `${outdir}/deckPreload.cjs`, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/renderer/renderer.ts'], outfile: `${outdir}/renderer/renderer.js`, platform: 'browser', format: 'iife', target: 'chrome140' }),
  // Run by the app's CLI mode (src/main/cliMode.ts), which the wrappers in src/cli start.
  build({ ...common, entryPoints: ['../agent/src/envcli/main.ts'], outfile: `${outdir}/cli/authdeck.cjs`, platform: 'node', format: 'cjs', target: 'node22' }),
]);

cpSync('src/renderer/index.html', `${outdir}/renderer/index.html`);
cpSync('src/renderer/styles.css', `${outdir}/renderer/styles.css`);
cpSync('src/renderer/fonts', `${outdir}/renderer/fonts`, { recursive: true });
cpSync('src/cli', `${outdir}/cli`, { recursive: true });
cpSync('resources/tray', `${outdir}/resources`, { recursive: true });
cpSync('resources/icon.png', `${outdir}/resources/icon.png`);
exportDeck(path.resolve(outdir, 'deck'));
console.log(`built ${outdir}/`);

/** The app's web build, as the deck window loads it. Fails the build when the export fails. */
function exportDeck(target) {
  const args = ['expo', 'export', '--platform', 'web', '--output-dir', target];
  const run = spawnSync('npx', args, { cwd: path.resolve('..', 'app'), stdio: 'inherit', shell: process.platform === 'win32' });
  if (run.status !== 0) throw new Error(`The deck's web export failed (exit ${run.status ?? run.signal}). Run \`npm install\` in app/, then try again.`);
  if (!existsSync(path.join(target, 'index.html'))) throw new Error(`The deck's web export left no index.html in ${target}.`);
}

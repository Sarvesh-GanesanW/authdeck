// Bundles the main process (with the agent), the preload scripts, the renderer and the `authdeck`
// command (out/authdeck.cjs, packed inside app.asar for ASAR integrity validation; out/cli holds
// only the thin OS launcher wrappers shipped in resources/cli via extraResources) into out/, and
// exports the app's web build into out/deck for the computer deck window (served from authdeck-deck://app).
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
  // Bundled inside app.asar beside out/main.cjs and loaded lazily by src/main/cliMode.ts.
  build({ ...common, entryPoints: ['../agent/src/envcli/main.ts'], outfile: `${outdir}/authdeck.cjs`, platform: 'node', format: 'cjs', target: 'node22' }),
]);

cpSync('src/renderer/index.html', `${outdir}/renderer/index.html`);
cpSync('src/renderer/styles.css', `${outdir}/renderer/styles.css`);
// The fonts are the app's own files, with their licence; the signs come with lucide's.
cpSync('../app/assets/fonts', `${outdir}/renderer/fonts`, { recursive: true });
cpSync('src/renderer/lucide-LICENSE.txt', `${outdir}/renderer/lucide-LICENSE.txt`);
cpSync('src/cli', `${outdir}/cli`, { recursive: true });
cpSync('resources/tray', `${outdir}/resources`, { recursive: true });
cpSync('resources/icon.png', `${outdir}/resources/icon.png`);
cpSync('resources/icon.ico', `${outdir}/resources/icon.ico`);
exportDeck(path.resolve(outdir, 'deck'));
console.log(`built ${outdir}/`);

/** The app's web build, as the deck window loads it. Fails the build when the export fails. */
function exportDeck(target) {
  const args = ['expo', 'export', '--platform', 'web', '--output-dir', target];
  const run = spawnSync('npx', args, { cwd: path.resolve('..', 'app'), stdio: 'inherit', shell: process.platform === 'win32' });
  if (run.status !== 0) throw new Error(`The deck's web export failed (exit ${run.status ?? run.signal}). Run \`npm install\` in app/, then try again.`);
  if (!existsSync(path.join(target, 'index.html'))) throw new Error(`The deck's web export left no index.html in ${target}.`);
}

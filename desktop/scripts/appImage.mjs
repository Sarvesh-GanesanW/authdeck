// electron-builder puts six old libraries of its own into every AppImage, in usr/lib: libindicator,
// libappindicator, GConf, libnotify, libXss and libXtst, several of them under the GPL or LGPL. AuthDeck
// Agent needs none of them there. Electron draws its tray sign over D-Bus, never touches GConf, libXss or
// libXtst, and looks for libnotify on the computer itself, where every desktop with notifications has it.
//
// electron-builder has no setting that leaves them out, but it takes its AppImage tools from
// APPIMAGE_TOOLS_PATH when that is set. So before the AppImage is packed (afterPack) it gets a copy of its
// own tools with no libraries in it, and after the build (afterAllArtifactBuild) the AppImage is looked into.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const X64 = 1; // builder-util's Arch.x64
const COPY = path.join(os.tmpdir(), 'authdeck-appimage-tools-');

/** Points electron-builder at a copy of its AppImage tools without their libraries, new for every build. */
export async function leaveOutLibraries(toolset) {
  if (process.env.APPIMAGE_TOOLS_PATH?.startsWith(COPY)) return;
  const require = createRequire(createRequire(import.meta.url).resolve('electron-builder/package.json'));
  const { getAppImageTools } = require('app-builder-lib/out/toolsets/linux');
  // Fetches the tools first, when this computer doesn't have them yet.
  const { runtimeLibraries } = await getAppImageTools(toolset ?? '0.0.0', X64);
  const tools = path.resolve(runtimeLibraries, '..', '..');
  const copy = fs.mkdtempSync(COPY);
  // Symlinks stay as they are written: followed, they would point back into the tools they came from.
  fs.cpSync(tools, copy, { recursive: true, verbatimSymlinks: true, filter: (from) => !path.resolve(from).startsWith(runtimeLibraries + path.sep) });
  process.env.APPIMAGE_TOOLS_PATH = copy;
}

/** The files an AppImage holds in usr/lib. It unpacks only that folder, into a folder of its own. */
export function librariesIn(appImage) {
  const into = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-appimage-'));
  try {
    const run = spawnSync(path.resolve(appImage), ['--appimage-extract', 'usr/lib/*'], { cwd: into, encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`Could not look into ${appImage}: ${run.error?.message ?? run.stderr}`);
    const lib = path.join(into, 'squashfs-root', 'usr', 'lib');
    return fs.existsSync(lib) ? fs.readdirSync(lib, { recursive: true }) : [];
  } finally {
    fs.rmSync(into, { recursive: true, force: true });
  }
}

/**
 * electron-builder's afterAllArtifactBuild hook: fails the build when an AppImage carries libraries, as it
 * would if a new electron-builder packed it another way. Their licences are not in THIRD-PARTY-LICENCES.txt.
 *
 * @param {{ artifactPaths: string[] }} result
 */
export default function checkAppImages({ artifactPaths }) {
  for (const appImage of artifactPaths.filter((file) => file.endsWith('.AppImage'))) {
    const libraries = librariesIn(appImage);
    if (libraries.length) throw new Error(`${appImage} carries libraries in usr/lib: ${libraries.join(', ')}. See scripts/appImage.mjs.`);
  }
  const copy = process.env.APPIMAGE_TOOLS_PATH;
  if (copy?.startsWith(COPY)) fs.rmSync(copy, { recursive: true, force: true });
  return [];
}

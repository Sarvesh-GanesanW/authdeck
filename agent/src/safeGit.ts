/**
 * Finds git by the PATH alone. Windows looks for a program with a bare name in the working folder
 * first, and the working folder is somebody's repo: a `git.exe` that lies in it would be run.
 */
import fs from 'node:fs';
import path from 'node:path';

const NAMES = process.platform === 'win32' ? ['git.exe', 'git.com'] : ['git'];

function runs(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function same(folder: string): string {
  const full = path.resolve(folder);
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

/** The full path of git, or null without one. A PATH that names `cwd` or a relative folder doesn't count for it. */
export function findGit(cwd: string, pathEnv: string = process.env.PATH ?? ''): string | null {
  for (const raw of pathEnv.split(path.delimiter)) {
    const folder = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!folder || !path.isAbsolute(folder) || same(folder) === same(cwd)) continue;
    const found = NAMES.map((name) => path.join(folder, name)).find(runs);
    if (found) return found;
  }
  return null;
}

/** Links and forbidden folders for tests, on every system. The desktop's tests use it too. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Whether this account may make symbolic links to files. Windows gives that right to administrators
 * and in Developer Mode only; hard links and junctions (links to folders) need no right.
 */
const canLinkFiles = ((): boolean => {
  if (process.platform !== 'win32') return true;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-links-'));
  try {
    fs.symlinkSync(path.join(dir, 'none'), path.join(dir, 'link'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

/** For a test that is only about symbolic links to files; the reason shows in the test report. */
export const needsFileLinks: { skip: string | false } = { skip: !canLinkFiles && 'this Windows account may not make symbolic links to files' };

/** Puts a link to the file `target` at `at`: what anyone who can write there could plant. */
export function plantFileLink(target: string, at: string): void {
  if (canLinkFiles) fs.symlinkSync(target, at, 'file');
  else fs.linkSync(target, at);
}

/** Puts a link to the folder `target` at `at`, on Windows a junction. */
export function plantFolderLink(target: string, at: string): void {
  fs.symlinkSync(target, at, 'junction');
}

const EVERYONE = '*S-1-1-0';

/** What the system says when a folder can't be written, reading being allowed. */
export const FORBIDDEN = process.platform === 'win32' ? 'EPERM' : 'EACCES';

/** Forbids making anything in `folder` and returns what allows it again. Windows has no modes for that, but access lists. */
export function forbidWriting(folder: string): () => void {
  if (process.platform !== 'win32') {
    fs.chmodSync(folder, 0o500);
    return () => fs.chmodSync(folder, 0o700);
  }
  const icacls = (...args: string[]) => void execFileSync('icacls', [folder, ...args], { stdio: 'ignore', windowsHide: true });
  icacls('/deny', `${EVERYONE}:(WD,AD)`);
  return () => icacls('/remove:d', EVERYONE);
}

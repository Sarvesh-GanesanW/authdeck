/** Putting a finished file in place, the parts where disks and systems differ. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** What Windows answers while a virus scanner, a sync tool or a reader has the file open for a moment. */
const BUSY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
/** How long a rename waits for such a file. Much shorter than config.ts LOCK_STALE_MS, so a writer that waits is not taken for dead. */
const BUSY_WAIT_MS = 3000;
/** On a very busy computer one single call can take longer than that before Windows says no, so there are always this many. */
const BUSY_MIN_TRIES = 8;
const BUSY_RETRY_MS = 5;
/** With readers coming one after another a plain rename may never get its turn; after this long the old file is moved aside first. */
const MOVE_ASIDE_AFTER_MS = 25;

export function isBusyError(err: unknown): boolean {
  return process.platform === 'win32' && BUSY_CODES.has((err as NodeJS.ErrnoException).code ?? '');
}

export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Renames `temp` over `target`. Windows refuses that while anyone has the target open, even to
 * read it, so there it tries again for a moment.
 */
export function renameOver(temp: string, target: string): void {
  const start = performance.now();
  for (let tries = 1; ; tries++) {
    try {
      fs.renameSync(temp, target);
      return;
    } catch (err) {
      const waited = performance.now() - start;
      if (!isBusyError(err) || (waited > BUSY_WAIT_MS && tries >= BUSY_MIN_TRIES) || isFolder(target)) throw err;
      if (waited > MOVE_ASIDE_AFTER_MS && swapIn(temp, target)) return;
      sleepSync(BUSY_RETRY_MS);
    }
  }
}

/** The same without holding up the event loop. */
export async function renameOverAsync(temp: string, target: string): Promise<void> {
  const start = performance.now();
  for (let tries = 1; ; tries++) {
    try {
      return await fsp.rename(temp, target);
    } catch (err) {
      const waited = performance.now() - start;
      if (!isBusyError(err) || (waited > BUSY_WAIT_MS && tries >= BUSY_MIN_TRIES) || isFolder(target)) throw err;
      if (waited > MOVE_ASIDE_AFTER_MS && swapIn(temp, target)) return;
      await sleep(BUSY_RETRY_MS);
    }
  }
}

/** A folder in the target's place is no busy file: it stays, and the rename fails at once. */
function isFolder(target: string): boolean {
  return fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/** What `swapIn` calls the old file while it puts the new one in its place. */
const MOVED_ASIDE = /\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.old$/;

/**
 * A program that ended in the middle of `swapIn` left no file under the real name, only the one
 * moved aside: gives that its name back. Returns whether there was one.
 */
export function putBackMovedAside(target: string): boolean {
  const folder = path.dirname(target);
  if (process.platform !== 'win32' || fs.existsSync(target) || !fs.existsSync(folder)) return false;
  const written = (name: string) => fs.statSync(path.join(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const newest = fs
    .readdirSync(folder)
    .filter((name) => MOVED_ASIDE.test(name) && name.replace(MOVED_ASIDE, '') === path.basename(target))
    .sort((a, b) => written(b) - written(a))[0];
  if (newest === undefined) return false;
  try {
    placeNew(path.join(folder, newest), target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; // the writer was only slow, and has finished
  }
  fs.rmSync(path.join(folder, newest), { force: true, maxRetries: 5, retryDelay: BUSY_RETRY_MS });
  return true;
}

/** Does that for every file below the AuthDeck folder when the agent starts, and clears away old files left beside new ones. */
export function putBackAllMovedAside(home: string): void {
  if (process.platform !== 'win32' || !fs.existsSync(home)) return;
  for (const name of fs.readdirSync(home, { recursive: true, encoding: 'utf8' })) {
    if (!MOVED_ASIDE.test(name)) continue;
    const target = path.join(home, name.replace(MOVED_ASIDE, ''));
    if (!putBackMovedAside(target) && fs.existsSync(target)) fs.rmSync(path.join(home, name), { force: true, maxRetries: 5, retryDelay: BUSY_RETRY_MS });
  }
}

/** An open file can be renamed, only not replaced: moves the old one aside, puts the new one there, or takes the old one back. */
function swapIn(temp: string, target: string): boolean {
  const aside = `${target}.${crypto.randomUUID()}.old`;
  try {
    fs.renameSync(target, aside);
  } catch {
    return false;
  }
  try {
    fs.renameSync(temp, target);
  } catch {
    try {
      placeNew(aside, target);
    } catch {
      return false; // someone else's file is there by now, or the next try starts without one
    }
    fs.rmSync(aside, { force: true, maxRetries: 5, retryDelay: BUSY_RETRY_MS });
    return false;
  }
  fs.rmSync(aside, { force: true, maxRetries: 5, retryDelay: BUSY_RETRY_MS });
  return true;
}

/**
 * Puts the finished `temp` at `target` only if nothing is there; fails with EEXIST otherwise. A
 * hard link does it in one step; disks without them (exFAT, some network drives) get a copy.
 */
export function placeNew(temp: string, target: string): void {
  try {
    fs.linkSync(temp, target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
    fs.copyFileSync(temp, target, fs.constants.COPYFILE_EXCL);
  }
}

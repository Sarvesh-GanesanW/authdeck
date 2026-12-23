/** Putting a finished file in place, the parts where disks and systems differ. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

/** What Windows answers while a virus scanner, a sync tool or a reader has the file open for a moment. */
const BUSY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
/** How long a rename waits for such a file. Shorter than config.ts LOCK_STALE_MS, so a writer that waits is not taken for dead. */
const BUSY_WAIT_MS = 3000;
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
  for (;;) {
    try {
      fs.renameSync(temp, target);
      return;
    } catch (err) {
      const waited = performance.now() - start;
      if (!isBusyError(err) || waited > BUSY_WAIT_MS || isFolder(target)) throw err;
      if (waited > MOVE_ASIDE_AFTER_MS && swapIn(temp, target)) return;
      sleepSync(BUSY_RETRY_MS);
    }
  }
}

/** The same without holding up the event loop. */
export async function renameOverAsync(temp: string, target: string): Promise<void> {
  const start = performance.now();
  for (;;) {
    try {
      return await fsp.rename(temp, target);
    } catch (err) {
      const waited = performance.now() - start;
      if (!isBusyError(err) || waited > BUSY_WAIT_MS || isFolder(target)) throw err;
      if (waited > MOVE_ASIDE_AFTER_MS && swapIn(temp, target)) return;
      await sleep(BUSY_RETRY_MS);
    }
  }
}

/** A folder in the target's place is no busy file: it stays, and the rename fails at once. */
function isFolder(target: string): boolean {
  return fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory() ?? false;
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
    fs.renameSync(aside, target);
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

/**
 * `.part` files left behind: an upload the phone gave up on, or one a crash orphaned. Each one
 * idle for a week is deleted, at start-up and once a day.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PARTIAL_DIR, TRANSFER_ID } from './records';

export const STALE_PART_MS = 7 * 24 * 60 * 60 * 1000;
export const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const PART_SUFFIX = '.part';

/** Only names the agent gives a `.part`: someone else's `movie.mkv.part` is never touched. */
const isAgentPartName = (name: string): boolean => name.endsWith(PART_SUFFIX) && TRANSFER_ID.test(name.slice(0, -PART_SUFFIX.length));

/**
 * The partial folder's identity when it is one the agent may clean: a real folder, not a link
 * (another account could point one at the person's own files), and, where the system has owners,
 * owned by the agent's user. On FAT and exFAT the reported owner is the mounting user's, so the
 * agent's own folder passes there too. Null for anything else, or no folder at all.
 */
async function cleanableFolder(folder: string): Promise<{ dev: number; ino: number } | null> {
  const stats = await fsp.lstat(folder).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (!stats?.isDirectory()) return null;
  const uid = process.getuid?.();
  if (uid !== undefined && stats.uid !== uid) return null;
  return { dev: stats.dev, ino: stats.ino };
}

/**
 * Deletes the agent's `.part` files in `<receiveDir>/.authdeck-partial` last written over a week
 * ago, except those in `keep` (open transfers still in use). Returns how many it deleted. A
 * folder that doesn't exist, or that is not a real folder of the agent's user, is left alone.
 */
export async function removeStaleParts(receiveDir: string, now: number, keep: ReadonlySet<string>): Promise<number> {
  const folder = path.join(receiveDir, PARTIAL_DIR);
  const identity = await cleanableFolder(folder);
  if (!identity) return 0;
  const names = await fsp.readdir(folder);
  let removed = 0;
  for (const name of names) {
    const file = path.join(folder, name);
    if (!isAgentPartName(name) || keep.has(file)) continue;
    const stats = await fsp.lstat(file).catch(() => null);
    if (!stats?.isFile() || now - stats.mtimeMs < STALE_PART_MS) continue;
    // The folder could be swapped for a link while this runs: check it is still the same one.
    const current = await cleanableFolder(folder);
    if (current?.dev !== identity.dev || current.ino !== identity.ino) return removed;
    await fsp.rm(file, { force: true });
    removed++;
  }
  return removed;
}

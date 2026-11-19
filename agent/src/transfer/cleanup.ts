/**
 * `.part` files left behind: an upload the phone gave up on, or one a crash orphaned. Each one
 * idle for a week is deleted, at start-up and once a day.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PARTIAL_DIR } from './records';

export const STALE_PART_MS = 7 * 24 * 60 * 60 * 1000;
export const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const PART_SUFFIX = '.part';

/**
 * Deletes the `.part` files in `<receiveDir>/.authdeck-partial` last written over a week ago,
 * except those in `keep` (open transfers still in use). Returns how many it deleted. A folder
 * that doesn't exist has nothing to clean.
 */
export async function removeStaleParts(receiveDir: string, now: number, keep: ReadonlySet<string>): Promise<number> {
  const folder = path.join(receiveDir, PARTIAL_DIR);
  let names: string[];
  try {
    names = await fsp.readdir(folder);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw err;
  }
  let removed = 0;
  for (const name of names) {
    const file = path.join(folder, name);
    if (!name.endsWith(PART_SUFFIX) || keep.has(file)) continue;
    const stats = await fsp.lstat(file).catch(() => null);
    if (!stats?.isFile() || now - stats.mtimeMs < STALE_PART_MS) continue;
    await fsp.rm(file, { force: true });
    removed++;
  }
  return removed;
}

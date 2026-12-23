/**
 * Free space for a new upload. A `.part` is sparse, so two big offers could both pass a plain
 * free-space check; every open upload's bytes still to come count as used.
 */
import fsp from 'node:fs/promises';
import { doneBytes, type TransferRecord } from './records';

/** Free space a receive must leave behind, so a transfer never fills the disk to the last byte. */
export const FREE_SPACE_RESERVE = 256 * 1024 * 1024;

export type SpaceCheck = { ok: true } | { ok: false; needed: number; free: number };

/** Bytes the open uploads have been promised but not yet written. */
export function promisedBytes(records: readonly TransferRecord[]): number {
  return records.reduce((sum, record) => (record.direction === 'upload' ? sum + record.size - doneBytes(record) : sum), 0);
}

/** Whether `size` more bytes fit: free space less what is promised must hold them plus the reserve. */
export function checkSpace(size: number, freeOnDisk: number, records: readonly TransferRecord[]): SpaceCheck {
  const free = Math.max(0, freeOnDisk - promisedBytes(records));
  const needed = size + FREE_SPACE_RESERVE;
  return free >= needed ? { ok: true } : { ok: false, needed, free };
}

export async function freeBytesOnDisk(folder: string): Promise<number> {
  const stats = await fsp.statfs(folder);
  return stats.bavail * stats.bsize;
}

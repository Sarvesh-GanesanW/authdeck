/**
 * Transfer records: what each transfer is, how it splits into chunks, and which chunks are done
 * (with their SHA-256). Records live as one JSON file each under `<home>/transfers`, written
 * atomically, so a restarted agent resumes where it stopped. Upload bytes go to a preallocated
 * `<receive dir>/.authdeck-partial/<id>.part`, written at each chunk's offset.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export const MIN_CHUNK_SIZE = 1024 * 1024;
export const MAX_CHUNK_SIZE = 64 * 1024 * 1024;
/** Free space a receive must leave behind, so a transfer never fills the disk to the last byte. */
export const FREE_SPACE_RESERVE = 256 * 1024 * 1024;
const PARTIAL_DIR = '.authdeck-partial';
const RECORDS_DIR = 'transfers';
const TRANSFER_ID_BYTES = 16;

interface RecordBase {
  id: string;
  deviceId: string;
  /** The sanitized file name. */
  name: string;
  size: number;
  chunkSize: number;
  /** Per chunk: the SHA-256 (hex) once the chunk is fully written (upload) or fully read for sending (download). */
  chunkSha256: (string | null)[];
}

export interface UploadRecord extends RecordBase {
  direction: 'upload';
  receiveDir: string;
  partFile: string;
}

export interface DownloadRecord extends RecordBase {
  direction: 'download';
  sourcePath: string;
  sourceMtimeMs: number;
}

export type TransferRecord = UploadRecord | DownloadRecord;

export const chunkCount = (size: number, chunkSize: number): number => Math.ceil(size / chunkSize);

export function chunkLength(record: RecordBase, index: number): number {
  return Math.min(record.chunkSize, record.size - index * record.chunkSize);
}

export function isValidChunkSize(chunkSize: number): boolean {
  return Number.isInteger(chunkSize) && chunkSize >= MIN_CHUNK_SIZE && chunkSize <= MAX_CHUNK_SIZE;
}

export function newTransferId(): string {
  return crypto.randomBytes(TRANSFER_ID_BYTES).toString('hex');
}

export async function freeBytes(folder: string): Promise<number> {
  const stats = await fsp.statfs(folder);
  return stats.bavail * stats.bsize;
}

export function partFileFor(receiveDir: string, id: string): string {
  return path.join(receiveDir, PARTIAL_DIR, `${id}.part`);
}

/** Creates the `.part` file at its full size. Sparse on most file systems: the free-space check is what reserves room. */
export async function preallocatePart(partFile: string, size: number): Promise<void> {
  await fsp.mkdir(path.dirname(partFile), { recursive: true, mode: 0o700 });
  const handle = await fsp.open(partFile, 'wx', 0o600);
  try {
    await handle.truncate(size);
  } finally {
    await handle.close();
  }
}

export class TransferStore {
  private readonly folder: string;
  private readonly records = new Map<string, TransferRecord>();
  /** Saves of one record run one after another, so an older state never lands last. */
  private readonly saveQueues = new Map<string, Promise<void>>();

  constructor(home: string) {
    this.folder = path.join(home, RECORDS_DIR);
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    for (const file of fs.readdirSync(this.folder)) {
      if (!file.endsWith('.json')) continue;
      const record = JSON.parse(fs.readFileSync(path.join(this.folder, file), 'utf8')) as TransferRecord;
      this.records.set(record.id, record);
    }
  }

  get(id: string): TransferRecord | undefined {
    return this.records.get(id);
  }

  async add(record: TransferRecord): Promise<void> {
    this.records.set(record.id, record);
    await this.save(record);
  }

  save(record: TransferRecord): Promise<void> {
    const previous = this.saveQueues.get(record.id) ?? Promise.resolve();
    const next = previous.then(() => this.writeRecord(record));
    this.saveQueues.set(record.id, next.catch(() => undefined));
    return next;
  }

  async remove(id: string): Promise<void> {
    this.records.delete(id);
    await this.saveQueues.get(id);
    this.saveQueues.delete(id);
    await fsp.rm(this.recordFile(id), { force: true });
  }

  private recordFile(id: string): string {
    return path.join(this.folder, `${id}.json`);
  }

  private async writeRecord(record: TransferRecord): Promise<void> {
    if (!this.records.has(record.id)) return;
    const file = this.recordFile(record.id);
    const staging = `${file}.tmp`;
    await fsp.writeFile(staging, JSON.stringify(record), { mode: 0o600 });
    await fsp.rename(staging, file);
  }
}

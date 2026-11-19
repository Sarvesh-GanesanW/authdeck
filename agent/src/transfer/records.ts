/**
 * Transfer records: what each transfer is, how it splits into chunks, and which chunks are done
 * (with their SHA-256). Each lives as one JSON file under `<agent home>/transfers`, written
 * atomically after every change, so a restarted agent resumes where it stopped. Upload bytes go
 * to a preallocated `<receive dir>/.authdeck-partial/<id>.part`, written at each chunk's offset.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export const MIN_CHUNK_SIZE = 1024 * 1024;
export const MAX_CHUNK_SIZE = 64 * 1024 * 1024;
export const PARTIAL_DIR = '.authdeck-partial';
const RECORDS_DIR = 'transfers';
const ID_BYTES = 16;
export const TRANSFER_ID = /^[0-9a-f]{32}$/;

interface RecordBase {
  id: string;
  deviceId: string;
  /** The sanitized file name. */
  name: string;
  size: number;
  chunkSize: number;
  /** Per chunk: the SHA-256 (hex) once the chunk is fully written (upload) or fully read for sending (download). */
  chunkSha256: (string | null)[];
  createdAt: number;
  /** The first request on the transfer port for it; unset, the transfer was never started. */
  startedAt: number | null;
  /** The last request for it, on either port. */
  activeAt: number;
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

export function chunkLength(record: Pick<RecordBase, 'size' | 'chunkSize'>, index: number): number {
  return Math.min(record.chunkSize, record.size - index * record.chunkSize);
}

/** Bytes of the chunks marked done. */
export function doneBytes(record: TransferRecord): number {
  return record.chunkSha256.reduce((sum, sha256, index) => (sha256 === null ? sum : sum + chunkLength(record, index)), 0);
}

export function isValidChunkSize(chunkSize: unknown): chunkSize is number {
  return Number.isInteger(chunkSize) && (chunkSize as number) >= MIN_CHUNK_SIZE && (chunkSize as number) <= MAX_CHUNK_SIZE;
}

export function newTransferId(): string {
  return crypto.randomBytes(ID_BYTES).toString('hex');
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

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** A record file as this agent wrote it; anything else (damaged, or from a newer agent) is skipped. */
function isRecord(value: unknown): value is TransferRecord {
  const r = value as { [K in keyof UploadRecord | keyof DownloadRecord]?: unknown } | null;
  if (typeof r !== 'object' || r === null || typeof r.id !== 'string' || !TRANSFER_ID.test(r.id)) return false;
  if (!isText(r.deviceId) || !isText(r.name) || !isCount(r.size) || !isValidChunkSize(r.chunkSize) || !isCount(r.createdAt) || !isCount(r.activeAt)) return false;
  if (r.startedAt !== null && !isCount(r.startedAt)) return false;
  if (!Array.isArray(r.chunkSha256) || r.chunkSha256.length !== chunkCount(r.size, r.chunkSize)) return false;
  if (!r.chunkSha256.every((sha: unknown) => sha === null || (typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha)))) return false;
  if (r.direction === 'upload') return isText(r.receiveDir) && isText(r.partFile);
  return r.direction === 'download' && isText(r.sourcePath) && typeof r.sourceMtimeMs === 'number';
}

export class TransferStore {
  private readonly folder: string;
  private readonly records = new Map<string, TransferRecord>();
  /** Saves of one record run one after another, so an older state never lands last. */
  private readonly saveQueues = new Map<string, Promise<void>>();

  /** Loads the records in `<home>/transfers`. A file it can't use is deleted and reported through `skipped`. */
  constructor(home: string, skipped: (file: string) => void = () => {}) {
    this.folder = path.join(home, RECORDS_DIR);
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    for (const file of fs.readdirSync(this.folder)) {
      const full = path.join(this.folder, file);
      if (!file.endsWith('.json')) {
        // A staging file a crash left behind.
        if (file.endsWith('.tmp')) fs.rmSync(full, { force: true });
        continue;
      }
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      } catch {
        // Damaged: dropped below.
      }
      if (isRecord(parsed) && `${parsed.id}.json` === file) this.records.set(parsed.id, parsed);
      else {
        fs.rmSync(full, { force: true });
        skipped(file);
      }
    }
  }

  get(id: string): TransferRecord | undefined {
    return this.records.get(id);
  }

  all(): TransferRecord[] {
    return [...this.records.values()];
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

  /** Forgets the record at once (requests for it get 404 from now on) and deletes its file. */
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
    if (this.records.get(record.id) !== record) return;
    const file = this.recordFile(record.id);
    const staging = `${file}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(staging, JSON.stringify(record), { mode: 0o600 });
    await fsp.rename(staging, file);
  }
}

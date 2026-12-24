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
import { renameOverAsync } from '../files';
import { sanitizeName } from './names';

/** No single file over 1 TiB: a typo in a size, not a real file. */
export const MAX_FILE_SIZE = 2 ** 40;
export const MIN_CHUNK_SIZE = 1024 * 1024;
export const MAX_CHUNK_SIZE = 64 * 1024 * 1024;
export const PARTIAL_DIR = '.authdeck-partial';
export const RECORDS_DIR = 'transfers';
/** Not `.json`: an agent before 0.6.1 would take it for an open transfer. */
const FINISHED_SUFFIX = '.finished';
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
  /** What the device asked for when it was opened: it may ask once more if it never heard the reply. */
  openedFor?: string;
}

/** Which file on disk a `.part` is (device and inode, as decimal strings: an inode can pass 2^53). */
export interface FileIdentity {
  dev: string;
  ino: string;
}

export interface UploadRecord extends RecordBase {
  direction: 'upload';
  receiveDir: string;
  /** Always `partFileFor(receiveDir, id)`; a record saying otherwise is refused on load. */
  partFile: string;
  /** The `.part` the agent created: a file found at `partFile` later must be this one. */
  partIdentity: FileIdentity;
  /**
   * Whether the partial folder was shown to be private (owned by the agent's user, 0700). False on
   * Windows and on volumes without permissions (FAT, exFAT): there finish re-hashes the `.part`.
   */
  partPrivate: boolean;
}

export interface DownloadRecord extends RecordBase {
  direction: 'download';
  /** The real path (links resolved) when it was offered. */
  sourcePath: string;
  sourceMtimeMs: number;
  /** The file offered: a file opened at `sourcePath` later must be this one. */
  sourceIdentity: FileIdentity;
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

/** No link is followed when opening a `.part`. Windows has no such flag; see `ensurePartialDir`. */
const NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const PART_CREATE_FLAGS = fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW;
const PART_REOPEN_FLAGS = fs.constants.O_RDWR | NO_FOLLOW;
const PARTIAL_DIR_MODE = 0o700;
const PART_MODE = 0o600;
const GROUP_OR_OTHER_WRITE = 0o022;

/** A `.authdeck-partial` folder (or a `.part` in it) that the agent won't write through. */
export class UnsafePartialDirError extends Error {}

export async function fileIdentity(handle: fsp.FileHandle): Promise<FileIdentity> {
  const stats = await handle.stat({ bigint: true });
  return { dev: stats.dev.toString(), ino: stats.ino.toString() };
}

export const sameFile = (a: FileIdentity, b: FileIdentity): boolean => a.dev === b.dev && a.ino === b.ino;

/**
 * Makes `<receiveDir>/.authdeck-partial` (0700) unless it exists, and refuses one that is a link
 * or not a folder. Owner and mode are checked by `assertPartialDirPrivate` once a `.part` shows
 * whether the volume keeps permissions at all.
 *
 * Windows: creating a symlink needs administrator rights or Developer Mode by default, so another
 * account can't plant one there in the usual set-up; `O_NOFOLLOW` does not exist, and what holds
 * regardless is the identity check (`sameFile`, with NTFS file ids as `ino`) on every reopen and
 * after the file is put in place.
 */
async function ensurePartialDir(folder: string): Promise<void> {
  await fsp.mkdir(path.dirname(folder), { recursive: true });
  try {
    await fsp.mkdir(folder, { mode: PARTIAL_DIR_MODE });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  const stats = await fsp.lstat(folder);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new UnsafePartialDirError(`"${PARTIAL_DIR}" in the receive folder is not a plain folder. Delete it, or pick another folder under "Save received files to".`);
  }
}

/**
 * Refuses a partial folder another account could write in: owned by someone else, or writable by
 * group or others. Only where the volume keeps permissions (`keepsPermissions`): FAT and exFAT
 * report made-up owners and modes, and there the identity checks and finish's re-hash are what
 * protect the upload. Returns whether the folder was shown private; false when the check could not
 * run (no permissions on the volume, or Windows, which has no POSIX owner to compare).
 */
async function assertPartialDirPrivate(folder: string, keepsPermissions: boolean): Promise<boolean> {
  const uid = process.getuid?.();
  if (!keepsPermissions || uid === undefined) return false;
  const stats = await fsp.lstat(folder);
  if (stats.uid !== uid || (stats.mode & GROUP_OR_OTHER_WRITE) !== 0) {
    throw new UnsafePartialDirError(
      `"${PARTIAL_DIR}" in the receive folder belongs to another account or others can write in it. Delete that folder (the agent makes a private one), or pick another folder under "Save received files to".`,
    );
  }
  return true;
}

/** A `.part` the agent created, open for the whole transfer. */
export interface OpenPart {
  handle: fsp.FileHandle;
  identity: FileIdentity;
  /** The partial folder was shown private (see `assertPartialDirPrivate`). */
  isPrivate: boolean;
}

/**
 * Creates the `.part` file at its full size and returns it open: the transfer writes through
 * this handle only, so a link or file swapped in at the path later is never written to. Sparse
 * on most file systems: the free-space check is what reserves room.
 */
export async function preallocatePart(partFile: string, size: number): Promise<OpenPart> {
  const folder = path.dirname(partFile);
  await ensurePartialDir(folder);
  const handle = await fsp.open(partFile, PART_CREATE_FLAGS, PART_MODE);
  try {
    // A volume without permissions reports some other mode for a file just made 0600.
    const keepsPermissions = ((await handle.stat()).mode & 0o777) === PART_MODE;
    const isPrivate = await assertPartialDirPrivate(folder, keepsPermissions);
    await handle.truncate(size);
    return { handle, identity: await fileIdentity(handle), isPrivate };
  } catch (err) {
    await handle.close();
    await fsp.rm(partFile, { force: true });
    throw err;
  }
}

/**
 * Reopens a `.part` after an agent restart. Refuses a link, and anything that is not the file the
 * agent created (`expected`), as when another file was moved in at that path.
 */
export async function reopenPart(partFile: string, expected: FileIdentity): Promise<fsp.FileHandle> {
  const handle = await fsp.open(partFile, PART_REOPEN_FLAGS);
  try {
    if (!(await handle.stat()).isFile() || !sameFile(await fileIdentity(handle), expected)) {
      throw new UnsafePartialDirError('The unfinished file on the computer was replaced by another file.');
    }
    return handle;
  } catch (err) {
    await handle.close();
    throw err;
  }
}

/** What a download's source was when offered: the file a later open must find. */
export interface SourceSnapshot {
  sourcePath: string;
  sourceIdentity: FileIdentity;
  size: number;
  sourceMtimeMs: number;
}

/** The file offered for download is gone, was replaced, or was changed since. */
export class SourceChangedError extends Error {}

// O_NONBLOCK: a FIFO put at the path would otherwise block the open until someone writes to it.
const SOURCE_OPEN_FLAGS = fs.constants.O_RDONLY | NO_FOLLOW | (fs.constants.O_NONBLOCK ?? 0);

/** Opens a file to send, read-only, without following a link at the path or blocking on a FIFO. */
export const openForSending = (file: string): Promise<fsp.FileHandle> => fsp.open(file, SOURCE_OPEN_FLAGS);

/**
 * Opens a download's source for the whole transfer: every chunk is read through this handle, so a
 * file or link put at the path later is never served. Refuses a link at the path, and anything
 * that is not the offered file with the offered size and modification time.
 */
export async function openSource(expected: SourceSnapshot): Promise<fsp.FileHandle> {
  let handle: fsp.FileHandle;
  try {
    handle = await openForSending(expected.sourcePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ELOOP' || code === 'EISDIR') throw new SourceChangedError('The offered file is gone or was replaced.');
    throw err;
  }
  try {
    const stats = await handle.stat();
    const isSame = stats.isFile() && stats.size === expected.size && stats.mtimeMs === expected.sourceMtimeMs && sameFile(await fileIdentity(handle), expected.sourceIdentity);
    if (!isSame) throw new SourceChangedError('The offered file was changed or replaced.');
    return handle;
  } catch (err) {
    await handle.close();
    throw err;
  }
}

export const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
// macOS reports negative inode numbers for empty files on exFAT.
const isDecimal = (value: unknown): boolean => typeof value === 'string' && /^-?\d{1,20}$/.test(value);
export const isAbsolutePath = (value: unknown): value is string => isText(value) && path.isAbsolute(value);
export const isIdentity = (value: unknown): value is FileIdentity => {
  const id = value as { dev?: unknown; ino?: unknown } | null;
  return typeof id === 'object' && id !== null && isDecimal(id.dev) && isDecimal(id.ino);
};

export function isSafeName(name: string): boolean {
  try {
    return sanitizeName(name) === name;
  } catch {
    return false;
  }
}

/** A record file as this agent wrote it; anything else (damaged, or from a newer agent) is skipped. */
function isRecord(value: unknown): value is TransferRecord {
  const r = value as { [K in keyof UploadRecord | keyof DownloadRecord]?: unknown } | null;
  if (typeof r !== 'object' || r === null || typeof r.id !== 'string' || !TRANSFER_ID.test(r.id)) return false;
  if (!isText(r.deviceId) || !isText(r.name) || !isSafeName(r.name) || !isCount(r.size) || r.size > MAX_FILE_SIZE || !isValidChunkSize(r.chunkSize) || !isCount(r.createdAt) || !isCount(r.activeAt)) return false;
  if (r.startedAt !== null && !isCount(r.startedAt)) return false;
  if (r.openedFor !== undefined && !isText(r.openedFor)) return false;
  if (!Array.isArray(r.chunkSha256) || r.chunkSha256.length !== chunkCount(r.size, r.chunkSize)) return false;
  if (!r.chunkSha256.every((sha: unknown) => sha === null || (typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha)))) return false;
  if (r.direction === 'upload') {
    // The `.part` path is derived, never read back: a record naming another file would have the
    // agent delete that file when the transfer ends.
    const isOwnPart = isAbsolutePath(r.receiveDir) && r.partFile === partFileFor(r.receiveDir, r.id);
    return isOwnPart && isIdentity(r.partIdentity) && typeof r.partPrivate === 'boolean';
  }
  return r.direction === 'download' && isAbsolutePath(r.sourcePath) && typeof r.sourceMtimeMs === 'number' && isIdentity(r.sourceIdentity);
}

/** An upload that has all its bytes but no `.part`: the agent ended after moving it into its place. */
const isPlaced = (record: TransferRecord): boolean => record.direction === 'upload' && !record.chunkSha256.includes(null) && !fs.existsSync(record.partFile);

export class TransferStore {
  /** Uploads whose file had been put in place when the agent ended, oldest first (see finished.ts). */
  readonly finishedBefore: UploadRecord[] = [];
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
      if (!file.endsWith('.json') && !file.endsWith(FINISHED_SUFFIX)) {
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
      if (isRecord(parsed) && `${parsed.id}.json` === file && !isPlaced(parsed)) this.records.set(parsed.id, parsed);
      else if (isRecord(parsed) && parsed.direction === 'upload' && path.parse(file).name === parsed.id) this.finishedBefore.push(parsed);
      else {
        fs.rmSync(full, { force: true });
        skipped(file);
      }
    }
    this.finishedBefore.sort((a, b) => a.activeAt - b.activeAt);
  }

  get(id: string): TransferRecord | undefined {
    return this.records.get(id);
  }

  all(): TransferRecord[] {
    return [...this.records.values()];
  }

  async add(record: TransferRecord): Promise<void> {
    this.records.set(record.id, record);
    try {
      await this.save(record);
    } catch (err) {
      if (this.records.get(record.id) === record) this.records.delete(record.id);
      throw err;
    }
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

  /** Forgets the record of an upload that is in its place, but leaves it on disk for a restart, until `dropFinished`. */
  async finish(id: string): Promise<void> {
    this.records.delete(id);
    await this.saveQueues.get(id);
    this.saveQueues.delete(id);
    await renameOverAsync(this.recordFile(id), this.finishedFile(id));
  }

  async dropFinished(id: string): Promise<void> {
    await fsp.rm(this.finishedFile(id), { force: true });
    if (!this.records.has(id)) await fsp.rm(this.recordFile(id), { force: true });
  }

  private finishedFile(id: string): string {
    return path.join(this.folder, `${id}${FINISHED_SUFFIX}`);
  }

  private recordFile(id: string): string {
    return path.join(this.folder, `${id}.json`);
  }

  private async writeRecord(record: TransferRecord): Promise<void> {
    if (this.records.get(record.id) !== record) return;
    const file = this.recordFile(record.id);
    const staging = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fsp.writeFile(staging, JSON.stringify(record), { mode: 0o600 });
      await renameOverAsync(staging, file);
    } catch (err) {
      await fsp.rm(staging, { force: true }).catch(() => {});
      throw err;
    }
  }
}

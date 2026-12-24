/**
 * The HTTPS routes on the transfer port (protocol in docs/file-transfer.md):
 *
 *   GET  /ft/v1/transfers/:id                 status: size, chunk size, done chunks and their SHA-256
 *   PUT  /ft/v1/transfers/:id/chunks/:index   upload one chunk (exact Content-Length)
 *   GET  /ft/v1/transfers/:id/data            download one chunk (Range: bytes=start-end, one chunk)
 *   POST /ft/v1/transfers/:id/finish          upload: compare manifest, fsync, size check, place; download: close
 *
 * Finish and cancel of one transfer never interleave (`exclusive`). Once an upload's finish starts,
 * new chunk PUTs are refused and the ones already arriving are waited for before any check.
 *
 * Every request carries `Authorization: Bearer <token>` for that transfer.
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import { connectionKey, MAX_SOCKETS_PER_DEVICE } from './connections';
import type { FinishedTransfer, FinishedTransfers } from './finished';
import { placeWithoutOverwrite } from './names';
import {
  chunkCount,
  chunkLength,
  doneBytes,
  fileIdentity,
  openSource,
  reopenPart,
  sameFile,
  SourceChangedError,
  UnsafePartialDirError,
  type DownloadRecord,
  type TransferRecord,
  type TransferStore,
  type UploadRecord,
} from './records';
import type { TokenCheck, TokenStore } from './tokens';

const READ_BUFFER_BYTES = 1024 * 1024;
const RECEIVED_FILE_MODE = 0o644;
const WRITE_BATCH_BYTES = 1024 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;
/** A refused connection is closed; the peer gets this long to finish sending what it had started, so it reads the refusal. */
const REFUSED_SOCKET_GRACE_MS = 2000;
const ROUTE = /^\/ft\/v1\/transfers\/([0-9a-f]{32})(?:\/(chunks\/(\d{1,9})|data|finish))?$/;
const RANGE = /^bytes=(\d{1,16})-(\d{1,16})$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Test-only faults, each fired once: they stand in for a bad network or disk. Never set in the product. */
export interface TransferFaults {
  corruptChunk?: number;
  dropChunk?: number;
}

/** What the routes need from the rest of the agent. */
export interface RouteContext {
  tokens: TokenStore;
  transfers: TransferStore;
  /** Transfers that are through, for a phone that never got the reply to its finish. */
  finished: FinishedTransfers;
  faults: TransferFaults;
  now: () => number;
  /** Whether the device is still paired: tokens of an unpaired device stop at once. */
  isPaired: (deviceId: string) => boolean;
  /** Ties the request's connection to a device; false when the device holds too many. */
  claimConnection: (key: string, deviceId: string) => boolean;
  progress: {
    set: (record: TransferRecord, bytesDone: number) => void;
    add: (record: TransferRecord, bytes: number) => void;
  };
  /** Marks the upload's `.part` as downloaded (quarantine/MOTW) before it moves into the receive folder. */
  markPart: (record: UploadRecord) => Promise<void>;
  /** An upload was placed at `savedAs` in its receive folder. */
  uploaded: (record: UploadRecord, savedAs: string) => Promise<void>;
  downloaded: (record: DownloadRecord) => void;
  /** The upload can't go on (its `.part` was tampered with): end it and delete what is left. */
  failed: (record: UploadRecord) => Promise<void>;
  log: (line: string) => void;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), 'cache-control': 'no-store', ...headers });
  res.end(payload);
}

/**
 * Ends the connection after this response. Node would destroy the socket as soon as the response
 * is out; with a request body still arriving that is a TCP reset, which can make the client lose
 * the response. So only the sending side closes now, and the rest of the body is thrown away
 * unread, for a moment at most.
 */
function closeAfterResponse(req: http.IncomingMessage): void {
  const socket = req.socket;
  if (!socket || socket.destroyed) return;
  socket.destroySoon = () => {
    socket.end();
  };
  const timer = setTimeout(() => socket.destroy(), REFUSED_SOCKET_GRACE_MS);
  timer.unref();
  socket.once('close', () => clearTimeout(timer));
}

/** Waits for `res` to drain; returns false if the response closed or errored instead. */
async function waitForDrain(res: http.ServerResponse): Promise<boolean> {
  if (res.destroyed || res.writableEnded) return false;
  let onDrain!: () => void;
  let onAbort!: () => void;
  try {
    return await new Promise<boolean>((resolve) => {
      onDrain = () => resolve(true);
      onAbort = () => resolve(false);
      res.once('drain', onDrain);
      res.once('close', onAbort);
      res.once('error', onAbort);
    });
  } finally {
    res.off('drain', onDrain);
    res.off('close', onAbort);
    res.off('error', onAbort);
  }
}

/** Writes every byte of `buffers` at `offset`, looping if the OS performs a short writev. */
export async function writevAll(
  handle: { writev(buffers: readonly Buffer[], position?: number | null): Promise<{ bytesWritten: number }> },
  buffers: readonly Buffer[],
  offset: number,
): Promise<void> {
  let remaining: Buffer[] = buffers.filter((buf) => buf.length > 0);
  let position = offset;
  while (remaining.length > 0) {
    const { bytesWritten } = await handle.writev(remaining, position);
    if (bytesWritten <= 0) throw new Error('Short writev wrote 0 bytes.');
    position += bytesWritten;
    let skip = bytesWritten;
    let index = 0;
    while (index < remaining.length && skip >= remaining[index]!.length) {
      skip -= remaining[index]!.length;
      index += 1;
    }
    remaining = remaining.slice(index);
    if (skip > 0 && remaining.length > 0) remaining[0] = remaining[0]!.subarray(skip);
  }
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const pieces: Buffer[] = [];
  let total = 0;
  for await (const piece of req as AsyncIterable<Buffer>) {
    total += piece.length;
    if (total > MAX_JSON_BYTES) throw new HttpError(413, 'body_too_large', 'The JSON body is over 1 MB.');
    pieces.push(piece);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(pieces).toString('utf8'));
  } catch {
    throw new HttpError(400, 'bad_json', 'The body is not valid JSON.');
  }
}

function flipFirstByte(piece: Buffer): Buffer {
  const copy = Buffer.from(piece);
  copy[0] = (copy[0] ?? 0) ^ 0xff;
  return copy;
}

function bearerToken(req: http.IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;
}

function statusBody(record: TransferRecord): unknown {
  const chunks = record.chunkSha256.flatMap((sha256, index) => (sha256 ? [{ index, sha256 }] : []));
  return {
    id: record.id,
    direction: record.direction,
    name: record.name,
    size: record.size,
    chunkSize: record.chunkSize,
    chunkCount: chunkCount(record.size, record.chunkSize),
    chunks,
  };
}

function missingChunks(record: TransferRecord): number[] {
  return record.chunkSha256.flatMap((sha256, index) => (sha256 === null ? [index] : []));
}

function mismatchedChunks(record: TransferRecord, manifest: unknown): number[] {
  if (!Array.isArray(manifest) || manifest.length !== record.chunkSha256.length || !manifest.every((sha) => typeof sha === 'string' && SHA256_HEX.test(sha))) {
    throw new HttpError(400, 'bad_manifest', `Send "sha256": one lowercase hex hash per chunk (${record.chunkSha256.length}).`);
  }
  return record.chunkSha256.flatMap((sha256, index) => (sha256 === manifest[index] ? [] : [index]));
}

function rangeChunk(record: DownloadRecord, header: string | undefined): number {
  const match = header ? RANGE.exec(header) : null;
  if (!match) throw new HttpError(416, 'range_required', 'Ask for one chunk with Range: bytes=start-end.');
  const start = Number(match[1]);
  const end = Number(match[2]);
  const index = start / record.chunkSize;
  const isOneChunk = Number.isInteger(index) && index < chunkCount(record.size, record.chunkSize) && end === start + chunkLength(record, index) - 1;
  if (!isOneChunk) throw new HttpError(416, 'range_not_chunk', 'The range must be exactly one chunk.');
  return index;
}

const sourceChanged = (): HttpError =>
  new HttpError(409, 'source_changed', 'The file changed or moved on the computer since the transfer started; start it again.');

const transferGone = (): HttpError => new HttpError(404, 'transfer_unknown', 'The transfer was cancelled.');

/** Internal signal that the `.part` was swapped or linked; handled inside `exclusive`. */
class PartTamperedError extends Error {}

interface InFlight {
  settled: Promise<unknown>;
  abort: () => void;
}

interface DownloadInFlight extends InFlight {
  index: number;
  sent: number;
}

/** The SHA-256 of one chunk as it is now in the `.part`, read through the transfer's handle. */
async function hashChunkOnDisk(handle: fsp.FileHandle, record: UploadRecord, index: number): Promise<string> {
  const start = index * record.chunkSize;
  const length = chunkLength(record, index);
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(Math.min(READ_BUFFER_BYTES, length));
  for (let read = 0; read < length; ) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, length - read), start + read);
    if (bytesRead === 0) break;
    hash.update(buffer.subarray(0, bytesRead));
    read += bytesRead;
  }
  return hash.digest('hex');
}

export class TransferRoutes {
  /** The handle each transfer reads or writes through: an upload's `.part`, a download's source. */
  private readonly openFiles = new Map<string, Promise<fsp.FileHandle>>();
  /** Chunk PUTs being received, by `<id>/<index>`: each settles when its write is stored or failed. */
  private readonly chunksInFlight = new Map<string, InFlight>();
  /** Chunk GETs being served, by `<id>`: tracked so cancel/finish/stop never closes a handle mid-read. */
  private readonly downloadsInFlight = new Map<string, Set<DownloadInFlight>>();
  /** Uploads whose finish has started: no new chunk is taken. */
  private readonly finishing = new Set<string>();
  /** The last queued finish or cancel per transfer (see `exclusive`). */
  private readonly locks = new Map<string, Promise<void>>();

  constructor(private readonly ctx: RouteContext) {}

  readonly handler: http.RequestListener = (req, res) => {
    this.route(req, res).catch((error: unknown) => this.sendError(req, res, error));
  };

  /** Takes the handle `preallocatePart` or `openSource` opened; the transfer goes through it until it ends. */
  adoptFile(id: string, handle: fsp.FileHandle): void {
    this.openFiles.set(id, Promise.resolve(handle));
  }

  /**
   * Runs `task` once every earlier task for the same transfer has settled. Finish and cancel both
   * go through it, so a cancel never closes the `.part` under a finish halfway through placing it:
   * a placed file always gets its quarantine mark, and a cancelled one is never placed.
   */
  exclusive<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const run = previous.then(task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(id, tail);
    void tail.then(() => {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    });
    return run;
  }

  /** Waits until no finish or cancel is running, for `ms` at most. */
  async finishesSettled(ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const enough = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
    await Promise.race([Promise.all(this.locks.values()), enough]);
    clearTimeout(timer);
  }

  /** Aborts and waits for any chunk uploads or downloads of `id` still in flight. */
  async abortInFlight(id: string): Promise<void> {
    const uploads = [...this.chunksInFlight].filter(([key]) => key.startsWith(`${id}/`)).map(([, entry]) => entry);
    const downloads = [...(this.downloadsInFlight.get(id) ?? [])];
    const all = [...uploads, ...downloads];
    for (const entry of all) entry.abort();
    await Promise.all(all.map((entry) => entry.settled));
  }

  /** Closes the transfer's handle, if one is open. */
  async closeFile(id: string): Promise<void> {
    const handle = this.openFiles.get(id);
    this.openFiles.delete(id);
    if (!handle) return;
    try {
      await (await handle).close();
    } catch {
      // It never opened, or is closed already.
    }
  }

  /** Aborts all in-flight transfers and closes every open file handle (on shutdown). */
  async closeAllFiles(): Promise<void> {
    const all: InFlight[] = [...this.chunksInFlight.values()];
    for (const set of this.downloadsInFlight.values()) all.push(...set);
    for (const entry of all) entry.abort();
    await Promise.all(all.map((entry) => entry.settled));
    await Promise.all([...this.openFiles.keys()].map((id) => this.closeFile(id)));
  }

  private async route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const match = ROUTE.exec(new URL(req.url ?? '/', 'https://agent').pathname);
    if (!match) throw new HttpError(404, 'not_found', 'No such route.');
    const [, id = '', action, rawIndex] = match;
    const finished = this.ctx.finished.get(id);
    if (finished) return this.answerAgain(req, res, finished, action);
    const record = await this.authorize(req, id);
    if (action === undefined && req.method === 'GET') return sendJson(res, 200, statusBody(record));
    if (rawIndex !== undefined && req.method === 'PUT') return this.putChunk(req, res, record, rawIndex);
    if (action === 'data' && req.method === 'GET') return this.getChunk(req, res, record);
    if (action === 'finish' && req.method === 'POST') {
      return record.direction === 'upload' ? this.finishUpload(req, res, record) : this.finishDownload(res, record);
    }
    throw new HttpError(405, 'method_not_allowed', `${req.method} is not allowed here.`);
  }

  /**
   * A transfer that is through, asked about again: the connection broke before the reply to its
   * finish arrived. Its own device may look at it and finish it once more, and hears the same.
   */
  private answerAgain(req: http.IncomingMessage, res: http.ServerResponse, { record, reply }: FinishedTransfer, action: string | undefined): void {
    const isFinish = action === 'finish' && req.method === 'POST';
    const token = bearerToken(req);
    const deviceId = this.pairedDevice(isFinish ? this.ctx.tokens.checkFinish(token, record.id) : this.ctx.tokens.check(token, record.id));
    this.claimFor(req, record, deviceId);
    if (isFinish) return sendJson(res, 200, reply);
    if (action === undefined && req.method === 'GET') return sendJson(res, 200, statusBody(record));
    throw new HttpError(404, 'transfer_unknown', 'The transfer is finished.');
  }

  /** The device a token stands for: 401 when the token is no good, 403 when the device is no longer paired. */
  private pairedDevice(check: TokenCheck): string {
    if (!check.ok && check.refusal === 'device_unpaired') throw new HttpError(403, 'device_mismatch', 'This device is no longer paired with the computer.');
    if (!check.ok) throw new HttpError(401, check.refusal, 'Ask the agent for a new transfer token over the paired link.');
    const { deviceId } = check.grant;
    if (!this.ctx.isPaired(deviceId)) throw new HttpError(403, 'device_mismatch', 'This device is no longer paired with the computer.');
    return deviceId;
  }

  private async authorize(req: http.IncomingMessage, id: string): Promise<TransferRecord> {
    const deviceId = this.pairedDevice(this.ctx.tokens.check(bearerToken(req), id));
    const record = this.ctx.transfers.get(id);
    if (!record) throw new HttpError(404, 'transfer_unknown', 'The agent has no such transfer; start it again.');
    this.claimFor(req, record, deviceId);
    const now = this.ctx.now();
    record.activeAt = now;
    if (record.startedAt === null) {
      record.startedAt = now;
      this.ctx.progress.set(record, doneBytes(record));
      await this.ctx.transfers.save(record);
      if (this.ctx.transfers.get(id) !== record) throw transferGone();
    }
    return record;
  }

  /** The transfer must be this device's, and the device within its number of connections. */
  private claimFor(req: http.IncomingMessage, record: TransferRecord, deviceId: string): void {
    if (record.deviceId !== deviceId) throw new HttpError(403, 'device_mismatch', 'This transfer belongs to another device.');
    if (!this.ctx.claimConnection(connectionKey(req.socket.remoteAddress, req.socket.remotePort), deviceId)) {
      throw new HttpError(
        503,
        'too_many_connections',
        `This device is over its limit of ${MAX_SOCKETS_PER_DEVICE} connections to the computer. Wait for one of its transfers to finish, then try again.`,
      );
    }
  }

  /** This finish waited for another one of the same transfer: it hears what that one did, or that the transfer was cancelled. */
  private endedMeanwhile(res: http.ServerResponse, record: TransferRecord): void {
    const finished = this.ctx.finished.get(record.id);
    if (!finished) throw transferGone();
    sendJson(res, 200, finished.reply);
  }

  /** Takes a fault once: true the first time the chunk matches, false ever after. */
  private takeFault(kind: keyof TransferFaults, index: number): boolean {
    if (this.ctx.faults[kind] !== index) return false;
    delete this.ctx.faults[kind];
    return true;
  }

  // Upload ----------------------------------------------------------------------------------------

  /** The `.part` handle; after an agent restart, the `.part` reopened, refusing a link or another file. */
  private async partHandle(record: UploadRecord): Promise<fsp.FileHandle> {
    if (this.ctx.transfers.get(record.id) !== record) throw transferGone();
    let handle = this.openFiles.get(record.id);
    if (!handle) {
      handle = reopenPart(record.partFile, record.partIdentity);
      this.openFiles.set(record.id, handle);
    }
    let opened: fsp.FileHandle;
    try {
      opened = await handle;
    } catch (err) {
      if (this.openFiles.get(record.id) === handle) this.openFiles.delete(record.id);
      const { code } = err as NodeJS.ErrnoException;
      // Gone altogether counts too: no later try would find it.
      const isTampered = err instanceof UnsafePartialDirError || code === 'ELOOP' || code === 'ENOENT';
      if (isTampered) throw new PartTamperedError();
      throw err;
    }
    if (this.ctx.transfers.get(record.id) !== record) {
      if (this.openFiles.get(record.id) === handle) this.openFiles.delete(record.id);
      await opened.close().catch(() => {});
      throw transferGone();
    }
    return opened;
  }

  /** Ends an upload whose `.part` was swapped or linked; the log names no path. Must run inside `exclusive`. */
  private async partTampered(record: UploadRecord): Promise<HttpError> {
    if (this.ctx.transfers.get(record.id) === record) {
      this.ctx.log(`File transfer: the unfinished file for "${record.name}" was replaced by something else on the computer; the transfer was stopped.`);
      await this.ctx.failed(record);
    }
    return new HttpError(409, 'part_replaced', 'The unfinished file on the computer was deleted or replaced by another program; send the file again.');
  }

  /**
   * After the rename into place, the entry at `savedAs` must be the `.part` this transfer wrote.
   * A link or another file renamed in its place is unlinked (unlink never follows a link).
   */
  private async assertPlacedIsPart(record: UploadRecord, handle: fsp.FileHandle, savedAs: string): Promise<void> {
    const placed = path.join(record.receiveDir, savedAs);
    const stats = await fsp.lstat(placed, { bigint: true });
    const isPart = stats.isFile() && sameFile({ dev: stats.dev.toString(), ino: stats.ino.toString() }, await fileIdentity(handle));
    if (isPart) return;
    await fsp.unlink(placed);
    throw await this.partTampered(record);
  }

  /** Streams the body to the `.part` at `offset`, hashing as it goes. Returns the hash, or null if the body ended short. */
  private async receiveChunk(req: http.IncomingMessage, record: UploadRecord, handle: fsp.FileHandle, index: number, expected: number): Promise<string | null> {
    const offset = index * record.chunkSize;
    const hash = crypto.createHash('sha256');
    const corrupt = this.takeFault('corruptChunk', index);
    const drop = this.takeFault('dropChunk', index);
    let received = 0;
    // Socket reads arrive in ~16–64 KiB pieces; one positional writev per MiB keeps the event
    // loop from waiting on a file-system round trip for every piece.
    let batch: Buffer[] = [];
    let batchBytes = 0;
    const flush = async (): Promise<void> => {
      if (batchBytes === 0 || this.ctx.transfers.get(record.id) !== record) return;
      await writevAll(handle, batch, offset + received - batchBytes);
      this.ctx.progress.add(record, batchBytes);
      batch = [];
      batchBytes = 0;
    };
    for await (const raw of req as AsyncIterable<Buffer>) {
      if (this.ctx.transfers.get(record.id) !== record) return null;
      const piece = corrupt && received === 0 ? flipFirstByte(raw) : raw;
      if (received + piece.length > expected) throw new HttpError(400, 'chunk_too_long', 'The body is longer than its Content-Length.');
      hash.update(piece);
      batch.push(piece);
      batchBytes += piece.length;
      received += piece.length;
      if (batchBytes >= WRITE_BATCH_BYTES) await flush();
      if (drop && received >= expected / 2) {
        this.ctx.log(`test fault: dropping the connection halfway through chunk ${index}`);
        req.socket.destroy();
        return null;
      }
    }
    if (this.ctx.transfers.get(record.id) !== record) return null;
    await flush();
    return received === expected ? hash.digest('hex') : null;
  }

  private async putChunk(req: http.IncomingMessage, res: http.ServerResponse, record: TransferRecord, rawIndex: string): Promise<void> {
    if (record.direction !== 'upload') throw new HttpError(405, 'wrong_direction', 'Chunks are only sent to an upload.');
    const index = Number(rawIndex);
    if (index >= chunkCount(record.size, record.chunkSize)) throw new HttpError(400, 'chunk_out_of_range', `Chunk ${rawIndex} is not part of this transfer.`);
    const expected = chunkLength(record, index);
    if (req.headers['content-length'] === undefined) throw new HttpError(411, 'length_required', 'Send the chunk with a Content-Length.');
    const declared = Number(req.headers['content-length']);
    if (declared !== expected) throw new HttpError(400, 'wrong_length', `Chunk ${index} is ${expected} bytes, not ${declared}.`);
    if (this.ctx.transfers.get(record.id) !== record) throw transferGone();
    if (this.finishing.has(record.id)) throw new HttpError(409, 'chunk_busy', 'The transfer is finishing; it takes no more chunks. Wait for the finish reply.');
    const key = `${record.id}/${index}`;
    if (this.chunksInFlight.has(key)) throw new HttpError(409, 'chunk_busy', `Chunk ${index} is already being received.`);
    let tampered = false;
    const work = this.storeChunk(req, res, record, index, expected);
    this.chunksInFlight.set(key, {
      settled: work.catch(() => undefined),
      abort: () => {
        if (!req.complete) req.destroy();
        if (!res.writableEnded) res.destroy();
      },
    });
    try {
      await work;
    } catch (err) {
      if (err instanceof PartTamperedError) tampered = true;
      else throw err;
    } finally {
      this.chunksInFlight.delete(key);
    }
    if (tampered) throw await this.exclusive(record.id, () => this.partTampered(record));
  }

  private async storeChunk(req: http.IncomingMessage, res: http.ServerResponse, record: UploadRecord, index: number, expected: number): Promise<void> {
    try {
      if (record.chunkSha256[index] !== null) {
        // Overwriting a done chunk: forget it first, so a crash mid-write cannot leave it marked done.
        record.chunkSha256[index] = null;
        this.ctx.progress.set(record, doneBytes(record));
        await this.ctx.transfers.save(record);
      }
      const handle = await this.partHandle(record);
      const sha256 = await this.receiveChunk(req, record, handle, index, expected);
      if (sha256 === null) {
        this.ctx.progress.set(record, doneBytes(record));
        return;
      }
      await handle.datasync();
      if (this.ctx.transfers.get(record.id) !== record) throw transferGone();
      record.chunkSha256[index] = sha256;
      await this.ctx.transfers.save(record);
      sendJson(res, 200, { index, sha256 });
    } catch (error) {
      if (!(error instanceof PartTamperedError)) this.ctx.progress.set(record, doneBytes(record));
      throw error;
    }
  }

  /** Settles once every chunk PUT of the transfer that is arriving now has been stored or failed. */
  private async chunksSettled(id: string): Promise<void> {
    const arriving = [...this.chunksInFlight].filter(([key]) => key.startsWith(`${id}/`));
    await Promise.all(arriving.map(([, entry]) => entry.settled));
  }

  /** Forgets chunks that must be sent again and tells the phone which. */
  private async refuseChunks(record: UploadRecord, indexes: number[]): Promise<HttpError> {
    for (const index of indexes) record.chunkSha256[index] = null;
    await this.ctx.transfers.save(record);
    this.ctx.progress.set(record, doneBytes(record));
    return new HttpError(409, 'chunk_mismatch', 'These chunks arrived different from what was sent; send them again.', { chunks: indexes });
  }

  /**
   * Chunks whose bytes in the `.part` no longer match the hash taken as they arrived. Only run when
   * the partial folder could not be shown private (Windows, or FAT and exFAT, where every account
   * may open any file read-write): there another account can write into the `.part` through the
   * same file, which no identity check sees. In a folder that passed the owner and 0700 check only
   * the agent's own user can write the `.part`, and that user can change the finished file anyway,
   * so the extra read of the whole file is skipped to keep finish fast.
   */
  private async changedOnDisk(record: UploadRecord, handle: fsp.FileHandle): Promise<number[]> {
    if (record.partPrivate) return [];
    const changed: number[] = [];
    for (let index = 0; index < record.chunkSha256.length; index++) {
      if ((await hashChunkOnDisk(handle, record, index)) !== record.chunkSha256[index]) changed.push(index);
    }
    return changed;
  }

  private async finishUpload(req: http.IncomingMessage, res: http.ServerResponse, record: UploadRecord): Promise<void> {
    const body = await readJson(req);
    const manifest = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as { sha256?: unknown }).sha256 : undefined;
    await this.exclusive(record.id, async () => {
      this.finishing.add(record.id);
      try {
        await this.chunksSettled(record.id);
        await this.placeUpload(res, record, manifest);
      } finally {
        this.finishing.delete(record.id);
      }
    });
  }

  private async placeUpload(res: http.ServerResponse, record: UploadRecord, manifest: unknown): Promise<void> {
    if (this.ctx.transfers.get(record.id) !== record) return this.endedMeanwhile(res, record);
    const missing = missingChunks(record);
    if (missing.length > 0) throw new HttpError(409, 'chunks_missing', 'Send the missing chunks first.', { chunks: missing });
    const mismatched = mismatchedChunks(record, manifest);
    if (mismatched.length > 0) throw await this.refuseChunks(record, mismatched);
    // Every check and change goes through the handle, never the path, which another program may
    // have swapped for a link.
    let handle: fsp.FileHandle;
    try {
      handle = await this.partHandle(record);
    } catch (err) {
      if (err instanceof PartTamperedError) throw await this.partTampered(record);
      throw err;
    }
    await handle.sync();
    const { size } = await handle.stat();
    if (size !== record.size) throw new HttpError(500, 'size_mismatch', `The received file is ${size} bytes, not ${record.size}.`);
    const changed = await this.changedOnDisk(record, handle);
    if (changed.length > 0) {
      this.ctx.log(`File transfer: ${changed.length} chunk(s) of "${record.name}" changed on the computer after they arrived; the phone sends them again.`);
      throw await this.refuseChunks(record, changed);
    }
    // The .part is owner-only while it fills; on volumes with POSIX permissions, give the finished file ordinary permissions.
    if (record.partPrivate) await handle.chmod(RECEIVED_FILE_MODE);
    // Mark the .part before moving it into the receive folder so it never appears there unmarked.
    await this.ctx.markPart(record);
    const savedAs = await placeWithoutOverwrite(record.partFile, record.receiveDir, record.name);
    await this.assertPlacedIsPart(record, handle, savedAs);
    const reply = { savedAs, size: record.size };
    this.ctx.finished.add(record, reply);
    await this.closeFile(record.id);
    this.ctx.tokens.revokeTransfer(record.id);
    await this.ctx.transfers.finish(record.id);
    await this.ctx.uploaded(record, savedAs);
    sendJson(res, 200, reply);
  }

  // Download --------------------------------------------------------------------------------------

  /** The source's handle; after an agent restart, the source reopened, refusing a link or another file. */
  private async sourceHandle(record: DownloadRecord): Promise<fsp.FileHandle> {
    if (this.ctx.transfers.get(record.id) !== record) throw transferGone();
    let handle = this.openFiles.get(record.id);
    if (!handle) {
      handle = openSource(record);
      this.openFiles.set(record.id, handle);
    }
    let opened: fsp.FileHandle;
    try {
      opened = await handle;
    } catch (err) {
      if (this.openFiles.get(record.id) === handle) this.openFiles.delete(record.id);
      if (err instanceof SourceChangedError) throw sourceChanged();
      throw err;
    }
    if (this.ctx.transfers.get(record.id) !== record) {
      if (this.openFiles.get(record.id) === handle) this.openFiles.delete(record.id);
      await opened.close().catch(() => {});
      throw transferGone();
    }
    return opened;
  }

  /** Total bytes served for `record` plus the furthest in-flight progress of each unserved chunk. */
  private downloadBytesDone(record: DownloadRecord): number {
    let total = doneBytes(record);
    const active = this.downloadsInFlight.get(record.id);
    if (!active || active.size === 0) return total;
    const perChunk = new Map<number, number>();
    for (const entry of active) {
      if (record.chunkSha256[entry.index] !== null) continue;
      perChunk.set(entry.index, Math.max(perChunk.get(entry.index) ?? 0, entry.sent));
    }
    for (const sent of perChunk.values()) total += sent;
    return Math.min(record.size, total);
  }

  private async getChunk(req: http.IncomingMessage, res: http.ServerResponse, record: TransferRecord): Promise<void> {
    if (record.direction !== 'download') throw new HttpError(405, 'wrong_direction', 'Only a download has data to read.');
    const index = rangeChunk(record, req.headers.range);
    if (this.ctx.transfers.get(record.id) !== record) throw transferGone();
    let set = this.downloadsInFlight.get(record.id);
    if (!set) this.downloadsInFlight.set(record.id, (set = new Set()));
    let resolveSettled!: () => void;
    const entry: DownloadInFlight = {
      index,
      sent: 0,
      settled: new Promise<void>((resolve) => (resolveSettled = resolve)),
      abort: () => {
        if (!res.writableEnded) res.destroy();
      },
    };
    set.add(entry);
    let completed = false;
    try {
      const handle = await this.sourceHandle(record);
      // An edit in place keeps the file's identity: its size or modification time shows it.
      const stats = await handle.stat();
      if (stats.size !== record.size || stats.mtimeMs !== record.sourceMtimeMs) throw sourceChanged();
      if (res.destroyed || res.writableEnded || this.ctx.transfers.get(record.id) !== record) return;
      const start = index * record.chunkSize;
      const length = chunkLength(record, index);
      const corrupt = this.takeFault('corruptChunk', index);
      const drop = this.takeFault('dropChunk', index);
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'content-length': length,
        'content-range': `bytes ${start}-${start + length - 1}/${record.size}`,
        'x-chunk-index': index,
      });
      const hash = crypto.createHash('sha256');
      for (let sent = 0; sent < length; ) {
        if (res.destroyed || res.writableEnded || this.ctx.transfers.get(record.id) !== record) return;
        const piece = Buffer.allocUnsafe(Math.min(READ_BUFFER_BYTES, length - sent));
        const { bytesRead } = await handle.read(piece, 0, piece.length, start + sent);
        if (bytesRead === 0) {
          // The file shrank since the stat above.
          res.destroy();
          return;
        }
        if (res.destroyed || res.writableEnded || this.ctx.transfers.get(record.id) !== record) return;
        const data = piece.subarray(0, bytesRead);
        hash.update(data);
        const outgoing = corrupt && sent === 0 ? flipFirstByte(data) : data;
        sent += bytesRead;
        if (drop && sent >= length / 2) {
          this.ctx.log(`test fault: dropping the connection halfway through chunk ${index}`);
          res.socket?.destroy();
          return;
        }
        // Marked served before its last bytes go out, so a finish the phone sends on another
        // connection the moment they arrive already sees it.
        entry.sent = sent;
        if (sent === length) {
          this.markServed(record, index, hash.digest('hex'));
          completed = true;
          this.ctx.progress.set(record, this.downloadBytesDone(record));
          res.end(outgoing);
        } else {
          const flushed = res.write(outgoing);
          this.ctx.progress.set(record, this.downloadBytesDone(record));
          if (!flushed && !(await waitForDrain(res))) return;
        }
      }
      if (this.ctx.transfers.get(record.id) === record) await this.ctx.transfers.save(record);
    } finally {
      set.delete(entry);
      if (set.size === 0) this.downloadsInFlight.delete(record.id);
      if (!completed) this.ctx.progress.set(record, this.downloadBytesDone(record));
      resolveSettled();
    }
  }

  private markServed(record: DownloadRecord, index: number, sha256: string): void {
    if (this.ctx.transfers.get(record.id) === record) record.chunkSha256[index] = sha256;
  }

  private finishDownload(res: http.ServerResponse, record: DownloadRecord): Promise<void> {
    return this.exclusive(record.id, async () => {
      if (this.ctx.transfers.get(record.id) !== record) return this.endedMeanwhile(res, record);
      const missing = missingChunks(record);
      if (missing.length > 0) throw new HttpError(409, 'chunks_missing', 'Read every chunk before finishing.', { chunks: missing });
      const reply = { size: record.size };
      this.ctx.finished.add(record, reply);
      this.ctx.tokens.revokeTransfer(record.id);
      await this.ctx.transfers.remove(record.id);
      await this.abortInFlight(record.id);
      await this.closeFile(record.id);
      this.ctx.downloaded(record);
      sendJson(res, 200, reply);
    });
  }

  // Errors ----------------------------------------------------------------------------------------

  private sendError(req: http.IncomingMessage, res: http.ServerResponse, error: unknown): void {
    if (error instanceof HttpError) {
      const closes = error.status === 401 || error.status === 403 || error.status === 503 || error.status === 413 || !req.complete;
      if (closes) closeAfterResponse(req);
      if (!res.headersSent && !res.destroyed) {
        sendJson(res, error.status, { error: error.code, message: error.message, ...error.details }, closes ? { connection: 'close' } : {});
      } else if (!res.destroyed) {
        res.destroy();
      }
      return;
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOSPC') {
      closeAfterResponse(req);
      if (!res.headersSent && !res.destroyed) sendJson(res, 507, { error: 'disk_full', message: 'The computer ran out of space.' }, { connection: 'close' });
      else if (!res.destroyed) res.destroy();
      return;
    }
    if (code === 'ECONNRESET' || code === 'ERR_STREAM_PREMATURE_CLOSE' || (error as Error).message === 'aborted') return;
    // A file-system message names paths; the log gets the code only.
    this.ctx.log(`file transfer: unexpected ${code ?? (error as Error).name ?? 'error'} in ${req.method} request`);
    closeAfterResponse(req);
    if (!res.headersSent && !res.destroyed) sendJson(res, 500, { error: 'internal', message: 'The agent hit an unexpected error; see its log.' }, { connection: 'close' });
    else if (!res.destroyed) res.destroy();
  }
}

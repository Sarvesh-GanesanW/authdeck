/**
 * The HTTPS routes on the transfer port (protocol in docs/file-transfer.md):
 *
 *   GET  /ft/v1/transfers/:id                 status: size, chunk size, done chunks and their SHA-256
 *   PUT  /ft/v1/transfers/:id/chunks/:index   upload one chunk (exact Content-Length)
 *   GET  /ft/v1/transfers/:id/data            download one chunk (Range: bytes=start-end, one chunk)
 *   POST /ft/v1/transfers/:id/finish          upload: compare manifest, fsync, size check, place; download: close
 *
 * Every request carries `Authorization: Bearer <token>` for that transfer.
 */
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import { connectionKey } from './connections';
import { placeWithoutOverwrite } from './names';
import {
  chunkCount,
  chunkLength,
  doneBytes,
  fileIdentity,
  reopenPart,
  sameFile,
  UnsafePartialDirError,
  type DownloadRecord,
  type TransferRecord,
  type TransferStore,
  type UploadRecord,
} from './records';
import type { TokenStore } from './tokens';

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
  socket.destroySoon = () => {
    socket.end();
  };
  setTimeout(() => socket.destroy(), REFUSED_SOCKET_GRACE_MS).unref();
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

async function assertSourceUnchanged(record: DownloadRecord): Promise<void> {
  const stats = await fsp.stat(record.sourcePath).catch(() => null);
  if (!stats || stats.size !== record.size || stats.mtimeMs !== record.sourceMtimeMs) {
    throw new HttpError(409, 'source_changed', 'The file changed or moved on the computer since the transfer started; start it again.');
  }
}

export class TransferRoutes {
  /** Open `.part` handles, by transfer id. */
  private readonly openParts = new Map<string, Promise<fsp.FileHandle>>();
  private readonly chunksInFlight = new Set<string>();

  constructor(private readonly ctx: RouteContext) {}

  readonly handler: http.RequestListener = (req, res) => {
    this.route(req, res).catch((error: unknown) => this.sendError(req, res, error));
  };

  /** Takes the `.part` handle `preallocatePart` opened; the transfer writes through it until it ends. */
  adoptPart(id: string, handle: fsp.FileHandle): void {
    this.openParts.set(id, Promise.resolve(handle));
  }

  /** Closes the transfer's `.part` handle, if one is open. */
  async closePart(id: string): Promise<void> {
    const handle = this.openParts.get(id);
    this.openParts.delete(id);
    if (!handle) return;
    try {
      await (await handle).close();
    } catch {
      // It never opened, or is closed already.
    }
  }

  private async route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const match = ROUTE.exec(new URL(req.url ?? '/', 'https://agent').pathname);
    if (!match) throw new HttpError(404, 'not_found', 'No such route.');
    const [, id = '', action, rawIndex] = match;
    const record = await this.authorize(req, id);
    if (action === undefined && req.method === 'GET') return sendJson(res, 200, statusBody(record));
    if (rawIndex !== undefined && req.method === 'PUT') return this.putChunk(req, res, record, rawIndex);
    if (action === 'data' && req.method === 'GET') return this.getChunk(req, res, record);
    if (action === 'finish' && req.method === 'POST') {
      return record.direction === 'upload' ? this.finishUpload(req, res, record) : this.finishDownload(res, record);
    }
    throw new HttpError(405, 'method_not_allowed', `${req.method} is not allowed here.`);
  }

  private async authorize(req: http.IncomingMessage, id: string): Promise<TransferRecord> {
    const check = this.ctx.tokens.check(bearerToken(req), id);
    if (!check.ok && check.refusal === 'device_unpaired') throw new HttpError(403, 'device_mismatch', 'This device is no longer paired with the computer.');
    if (!check.ok) throw new HttpError(401, check.refusal, 'Ask the agent for a new transfer token over the paired link.');
    const { deviceId } = check.grant;
    if (!this.ctx.isPaired(deviceId)) throw new HttpError(403, 'device_mismatch', 'This device is no longer paired with the computer.');
    const record = this.ctx.transfers.get(id);
    if (!record) throw new HttpError(404, 'transfer_unknown', 'The agent has no such transfer; start it again.');
    if (record.deviceId !== deviceId) throw new HttpError(403, 'device_mismatch', 'This transfer belongs to another device.');
    if (!this.ctx.claimConnection(connectionKey(req.socket.remoteAddress, req.socket.remotePort), deviceId)) {
      throw new HttpError(503, 'too_many_connections', 'This device has too many connections open to the computer; use fewer at once.');
    }
    const now = this.ctx.now();
    record.activeAt = now;
    if (record.startedAt === null) {
      record.startedAt = now;
      this.ctx.progress.set(record, doneBytes(record));
      await this.ctx.transfers.save(record);
    }
    return record;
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
    let handle = this.openParts.get(record.id);
    if (!handle) {
      handle = reopenPart(record.partFile, record.partIdentity);
      this.openParts.set(record.id, handle);
    }
    try {
      return await handle;
    } catch (err) {
      this.openParts.delete(record.id);
      const isTampered = err instanceof UnsafePartialDirError || (err as NodeJS.ErrnoException).code === 'ELOOP';
      if (isTampered) throw await this.partTampered(record);
      throw err;
    }
  }

  /** Ends an upload whose `.part` was swapped or linked; the log names no path. */
  private async partTampered(record: UploadRecord): Promise<HttpError> {
    this.ctx.log(`File transfer: the unfinished file for "${record.name}" was replaced by something else on the computer; the transfer was stopped.`);
    await this.ctx.failed(record);
    return new HttpError(409, 'part_replaced', 'The unfinished file on the computer was replaced by another program; send the file again.');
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
      if (batchBytes === 0) return;
      await handle.writev(batch, offset + received - batchBytes);
      this.ctx.progress.add(record, batchBytes);
      batch = [];
      batchBytes = 0;
    };
    for await (const raw of req as AsyncIterable<Buffer>) {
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
    const key = `${record.id}/${index}`;
    if (this.chunksInFlight.has(key)) throw new HttpError(409, 'chunk_busy', `Chunk ${index} is already being received.`);
    this.chunksInFlight.add(key);
    try {
      if (record.chunkSha256[index] !== null) {
        // Overwriting a done chunk: forget it first, so a crash mid-write cannot leave it marked done.
        record.chunkSha256[index] = null;
        await this.ctx.transfers.save(record);
      }
      const handle = await this.partHandle(record);
      const sha256 = await this.receiveChunk(req, record, handle, index, expected);
      if (sha256 === null) {
        this.ctx.progress.set(record, doneBytes(record));
        return;
      }
      await handle.datasync();
      if (this.ctx.transfers.get(record.id) !== record) throw new HttpError(404, 'transfer_unknown', 'The transfer was cancelled.');
      record.chunkSha256[index] = sha256;
      await this.ctx.transfers.save(record);
      sendJson(res, 200, { index, sha256 });
    } catch (error) {
      this.ctx.progress.set(record, doneBytes(record));
      throw error;
    } finally {
      this.chunksInFlight.delete(key);
    }
  }

  private async finishUpload(req: http.IncomingMessage, res: http.ServerResponse, record: UploadRecord): Promise<void> {
    const body = (await readJson(req)) as { sha256?: unknown };
    const missing = missingChunks(record);
    if (missing.length > 0) throw new HttpError(409, 'chunks_missing', 'Send the missing chunks first.', { chunks: missing });
    if ([...this.chunksInFlight].some((key) => key.startsWith(`${record.id}/`))) {
      throw new HttpError(409, 'chunk_busy', 'A chunk of this transfer is still arriving; finish after it.');
    }
    const mismatched = mismatchedChunks(record, body.sha256);
    if (mismatched.length > 0) {
      for (const index of mismatched) record.chunkSha256[index] = null;
      await this.ctx.transfers.save(record);
      this.ctx.progress.set(record, doneBytes(record));
      throw new HttpError(409, 'chunk_mismatch', 'These chunks arrived different from what was sent; send them again.', { chunks: mismatched });
    }
    // Every check and change goes through the handle, never the path, which another program may
    // have swapped for a link.
    const handle = await this.partHandle(record);
    await handle.sync();
    const { size } = await handle.stat();
    if (size !== record.size) throw new HttpError(500, 'size_mismatch', `The received file is ${size} bytes, not ${record.size}.`);
    // The .part is owner-only while it fills; the finished file gets ordinary permissions.
    await handle.chmod(RECEIVED_FILE_MODE);
    const savedAs = await placeWithoutOverwrite(record.partFile, record.receiveDir, record.name);
    await this.assertPlacedIsPart(record, handle, savedAs);
    await this.closePart(record.id);
    this.ctx.tokens.revokeTransfer(record.id);
    await this.ctx.transfers.remove(record.id);
    await this.ctx.uploaded(record, savedAs);
    sendJson(res, 200, { savedAs, size: record.size });
  }

  // Download --------------------------------------------------------------------------------------

  private async getChunk(req: http.IncomingMessage, res: http.ServerResponse, record: TransferRecord): Promise<void> {
    if (record.direction !== 'download') throw new HttpError(405, 'wrong_direction', 'Only a download has data to read.');
    const index = rangeChunk(record, req.headers.range);
    await assertSourceUnchanged(record);
    const start = index * record.chunkSize;
    const length = chunkLength(record, index);
    const corrupt = this.takeFault('corruptChunk', index);
    const drop = this.takeFault('dropChunk', index);
    const source = fs.createReadStream(record.sourcePath, { start, end: start + length - 1, highWaterMark: READ_BUFFER_BYTES });
    // Opened before the headers go out, so a file that can't be read still gets a JSON error.
    await once(source, 'open');
    res.writeHead(206, {
      'content-type': 'application/octet-stream',
      'content-length': length,
      'content-range': `bytes ${start}-${start + length - 1}/${record.size}`,
      'x-chunk-index': index,
    });
    const hash = crypto.createHash('sha256');
    let sent = 0;
    try {
      for await (const piece of source as AsyncIterable<Buffer>) {
        hash.update(piece);
        const outgoing = corrupt && sent === 0 ? flipFirstByte(piece) : piece;
        sent += piece.length;
        if (drop && sent >= length / 2) {
          this.ctx.log(`test fault: dropping the connection halfway through chunk ${index}`);
          res.socket?.destroy();
          return;
        }
        if (!res.write(outgoing)) await once(res, 'drain');
        this.ctx.progress.add(record, piece.length);
      }
    } finally {
      source.destroy();
    }
    res.end();
    if (sent !== length || this.ctx.transfers.get(record.id) !== record) return;
    record.chunkSha256[index] = hash.digest('hex');
    await this.ctx.transfers.save(record);
  }

  private async finishDownload(res: http.ServerResponse, record: DownloadRecord): Promise<void> {
    this.ctx.tokens.revokeTransfer(record.id);
    await this.ctx.transfers.remove(record.id);
    this.ctx.downloaded(record);
    sendJson(res, 200, { size: record.size });
  }

  // Errors ----------------------------------------------------------------------------------------

  private sendError(req: http.IncomingMessage, res: http.ServerResponse, error: unknown): void {
    if (error instanceof HttpError) {
      const closes = error.status === 401 || error.status === 403 || error.status === 503;
      if (closes) closeAfterResponse(req);
      if (!res.headersSent) sendJson(res, error.status, { error: error.code, message: error.message, ...error.details }, closes ? { connection: 'close' } : {});
      else res.destroy();
      return;
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOSPC') {
      if (!res.headersSent) sendJson(res, 507, { error: 'disk_full', message: 'The computer ran out of space.' });
      return;
    }
    if (code === 'ECONNRESET' || code === 'ERR_STREAM_PREMATURE_CLOSE' || (error as Error).message === 'aborted') return;
    // A file-system message names paths; the log gets the code only.
    this.ctx.log(`file transfer: unexpected ${code ?? (error as Error).name ?? 'error'} in ${req.method} request`);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal', message: 'The agent hit an unexpected error; see its log.' });
    else res.destroy();
  }
}

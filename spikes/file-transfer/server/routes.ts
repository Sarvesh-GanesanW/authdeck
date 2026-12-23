/**
 * The HTTPS file-transfer routes (protocol in docs/file-transfer.md):
 *
 *   GET  /ft/v1/transfers/:id                 status: size, chunk size, done chunks and their SHA-256
 *   PUT  /ft/v1/transfers/:id/chunks/:index   upload one chunk (exact Content-Length)
 *   GET  /ft/v1/transfers/:id/data            download one chunk (Range: bytes=start-end, chunk-aligned)
 *   POST /ft/v1/transfers/:id/finish          upload: compare manifest, fsync, size check, place; download: close
 *
 * Every request carries `Authorization: Bearer <token>` for that transfer.
 */
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type http from 'node:http';
import { placeWithoutOverwrite } from './names.ts';
import type { TokenStore } from './tokens.ts';
import {
  chunkCount,
  chunkLength,
  type DownloadRecord,
  type TransferRecord,
  type TransferStore,
  type UploadRecord,
} from './transfers.ts';

const READ_BUFFER_BYTES = 1024 * 1024;
const RECEIVED_FILE_MODE = 0o644;
const WRITE_BATCH_BYTES = 1024 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;
const ROUTE = /^\/ft\/v1\/transfers\/([0-9a-f]{32})(?:\/(chunks\/(\d+)|data|finish))?$/;
const RANGE = /^bytes=(\d+)-(\d+)$/;

/** Test-only faults, each fired once per process: they stand in for a bad network or disk. */
export interface Faults {
  corruptChunk?: number;
  dropChunk?: number;
}

export interface RouteContext {
  tokens: TokenStore;
  transfers: TransferStore;
  faults: Faults;
  log: (line: string) => void;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const pieces: Buffer[] = [];
  let total = 0;
  for await (const piece of req as AsyncIterable<Buffer>) {
    total += piece.length;
    if (total > MAX_JSON_BYTES) throw new HttpError(413, 'body_too_large', 'The JSON body is over 1 MB.');
    pieces.push(piece);
  }
  try {
    return JSON.parse(Buffer.concat(pieces).toString('utf8'));
  } catch {
    throw new HttpError(400, 'bad_json', 'The body is not valid JSON.');
  }
}

/** Takes a fault once: true the first time the chunk matches, false ever after. */
function takeFault(faults: Faults, kind: keyof Faults, index: number): boolean {
  if (faults[kind] !== index) return false;
  delete faults[kind];
  return true;
}

function flipOneByte(piece: Buffer): Buffer {
  const copy = Buffer.from(piece);
  copy[0] = (copy[0] ?? 0) ^ 0xff;
  return copy;
}

function bearerToken(req: http.IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;
}

function authorize(ctx: RouteContext, req: http.IncomingMessage, id: string): TransferRecord {
  const check = ctx.tokens.check(bearerToken(req), id);
  if (!check.ok) throw new HttpError(401, check.refusal, 'Ask the agent for a new transfer token over the paired link.');
  const record = ctx.transfers.get(id);
  if (!record) throw new HttpError(404, 'transfer_unknown', 'The agent has no such transfer; start it again.');
  if (record.deviceId !== check.grant.deviceId) throw new HttpError(403, 'device_mismatch', 'This transfer belongs to another device.');
  return record;
}

function chunkIndex(record: TransferRecord, raw: string): number {
  const index = Number(raw);
  if (!Number.isSafeInteger(index) || index >= chunkCount(record.size, record.chunkSize)) {
    throw new HttpError(400, 'chunk_out_of_range', `Chunk ${raw} is not part of this transfer.`);
  }
  return index;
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

// Upload ------------------------------------------------------------------------------------------

const openParts = new Map<string, Promise<fsp.FileHandle>>();
const chunksInFlight = new Set<string>();

function partHandle(record: UploadRecord): Promise<fsp.FileHandle> {
  let handle = openParts.get(record.id);
  if (!handle) {
    handle = fsp.open(record.partFile, 'r+');
    openParts.set(record.id, handle);
  }
  return handle;
}

async function closePart(id: string): Promise<void> {
  const handle = openParts.get(id);
  openParts.delete(id);
  await (await handle)?.close();
}

/** Streams the request body to the `.part` at `offset`, hashing as it goes. Returns the hash, or null if the body ended short. */
async function receiveChunk(
  ctx: RouteContext,
  req: http.IncomingMessage,
  handle: fsp.FileHandle,
  index: number,
  offset: number,
  expected: number,
): Promise<string | null> {
  const hash = crypto.createHash('sha256');
  const corrupt = takeFault(ctx.faults, 'corruptChunk', index);
  const drop = takeFault(ctx.faults, 'dropChunk', index);
  let received = 0;
  // Socket reads arrive in ~16–64 KiB pieces; one positional writev per MiB keeps the
  // event loop from waiting on a file-system round trip for every piece.
  let batch: Buffer[] = [];
  let batchBytes = 0;
  const flush = async (): Promise<void> => {
    if (batchBytes === 0) return;
    await handle.writev(batch, offset + received - batchBytes);
    batch = [];
    batchBytes = 0;
  };
  for await (const raw of req as AsyncIterable<Buffer>) {
    const piece = corrupt && received === 0 ? flipOneByte(raw) : raw;
    if (received + piece.length > expected) throw new HttpError(400, 'chunk_too_long', 'The body is longer than its Content-Length.');
    hash.update(piece);
    batch.push(piece);
    batchBytes += piece.length;
    received += piece.length;
    if (batchBytes >= WRITE_BATCH_BYTES) await flush();
    if (drop && received >= expected / 2) {
      ctx.log(`fault: dropping the connection halfway through chunk ${index}`);
      req.socket.destroy();
      return null;
    }
  }
  await flush();
  return received === expected ? hash.digest('hex') : null;
}

async function putChunk(ctx: RouteContext, req: http.IncomingMessage, res: http.ServerResponse, record: TransferRecord, rawIndex: string): Promise<void> {
  if (record.direction !== 'upload') throw new HttpError(405, 'wrong_direction', 'Chunks are only sent to an upload.');
  const index = chunkIndex(record, rawIndex);
  const expected = chunkLength(record, index);
  const declared = Number(req.headers['content-length']);
  if (req.headers['content-length'] === undefined) throw new HttpError(411, 'length_required', 'Send the chunk with a Content-Length.');
  if (declared !== expected) throw new HttpError(400, 'wrong_length', `Chunk ${index} is ${expected} bytes, not ${declared}.`);
  const key = `${record.id}/${index}`;
  if (chunksInFlight.has(key)) throw new HttpError(409, 'chunk_busy', `Chunk ${index} is already being received.`);
  chunksInFlight.add(key);
  try {
    if (record.chunkSha256[index] !== null) {
      // Overwriting a done chunk: forget it first, so a crash mid-write cannot leave it marked done.
      record.chunkSha256[index] = null;
      await ctx.transfers.save(record);
    }
    const handle = await partHandle(record);
    const sha256 = await receiveChunk(ctx, req, handle, index, index * record.chunkSize, expected);
    if (sha256 === null) return;
    await handle.datasync();
    record.chunkSha256[index] = sha256;
    await ctx.transfers.save(record);
    sendJson(res, 200, { index, sha256 });
  } finally {
    chunksInFlight.delete(key);
  }
}

function missingChunks(record: TransferRecord): number[] {
  return record.chunkSha256.flatMap((sha256, index) => (sha256 === null ? [index] : []));
}

function mismatchedChunks(record: TransferRecord, manifest: unknown): number[] {
  if (!Array.isArray(manifest) || manifest.length !== record.chunkSha256.length) {
    throw new HttpError(400, 'bad_manifest', `Send "sha256": one hex hash per chunk (${record.chunkSha256.length}).`);
  }
  return record.chunkSha256.flatMap((sha256, index) => (sha256 === manifest[index] ? [] : [index]));
}

async function finishUpload(ctx: RouteContext, req: http.IncomingMessage, res: http.ServerResponse, record: UploadRecord): Promise<void> {
  const body = (await readJson(req)) as { sha256?: unknown };
  const missing = missingChunks(record);
  if (missing.length > 0) throw new HttpError(409, 'chunks_missing', 'Send the missing chunks first.', { chunks: missing });
  const mismatched = mismatchedChunks(record, body.sha256);
  if (mismatched.length > 0) {
    for (const index of mismatched) record.chunkSha256[index] = null;
    await ctx.transfers.save(record);
    throw new HttpError(409, 'chunk_mismatch', 'These chunks arrived different from what was sent; send them again.', { chunks: mismatched });
  }
  if (record.size > 0) {
    const handle = await partHandle(record);
    await handle.sync();
    await closePart(record.id);
  }
  const { size } = await fsp.stat(record.partFile);
  if (size !== record.size) throw new HttpError(500, 'size_mismatch', `The received file is ${size} bytes, not ${record.size}.`);
  // The .part is owner-only while it fills; the finished file gets ordinary permissions.
  await fsp.chmod(record.partFile, RECEIVED_FILE_MODE);
  const savedAs = placeWithoutOverwrite(record.partFile, record.receiveDir, record.name);
  ctx.tokens.revokeTransfer(record.id);
  await ctx.transfers.remove(record.id);
  ctx.log(`upload ${record.id.slice(0, 8)} saved as "${savedAs}" (${record.size} bytes)`);
  sendJson(res, 200, { savedAs, size: record.size });
}

// Download ----------------------------------------------------------------------------------------

function rangeChunk(record: DownloadRecord, header: string | undefined): number {
  const match = header ? RANGE.exec(header) : null;
  if (!match) throw new HttpError(416, 'range_required', 'Ask for one chunk with Range: bytes=start-end.');
  const start = Number(match[1]);
  const end = Number(match[2]);
  const index = start / record.chunkSize;
  const isChunkAligned = Number.isInteger(index) && index < chunkCount(record.size, record.chunkSize) && end === start + chunkLength(record, index) - 1;
  if (!isChunkAligned) throw new HttpError(416, 'range_not_chunk', 'The range must be exactly one chunk.');
  return index;
}

async function assertSourceUnchanged(record: DownloadRecord): Promise<void> {
  const stats = await fsp.stat(record.sourcePath).catch(() => null);
  if (!stats || stats.size !== record.size || stats.mtimeMs !== record.sourceMtimeMs) {
    throw new HttpError(409, 'source_changed', 'The file changed or moved on the computer since the transfer started; start it again.');
  }
}

async function getChunk(ctx: RouteContext, req: http.IncomingMessage, res: http.ServerResponse, record: TransferRecord): Promise<void> {
  if (record.direction !== 'download') throw new HttpError(405, 'wrong_direction', 'Only a download has data to read.');
  const index = rangeChunk(record, req.headers.range);
  await assertSourceUnchanged(record);
  const start = index * record.chunkSize;
  const length = chunkLength(record, index);
  const corrupt = takeFault(ctx.faults, 'corruptChunk', index);
  const drop = takeFault(ctx.faults, 'dropChunk', index);
  res.writeHead(206, {
    'content-type': 'application/octet-stream',
    'content-length': length,
    'content-range': `bytes ${start}-${start + length - 1}/${record.size}`,
    'x-chunk-index': index,
  });
  const hash = crypto.createHash('sha256');
  let sent = 0;
  const source = fs.createReadStream(record.sourcePath, { start, end: start + length - 1, highWaterMark: READ_BUFFER_BYTES });
  for await (const piece of source as AsyncIterable<Buffer>) {
    hash.update(piece);
    const outgoing = corrupt && sent === 0 ? flipOneByte(piece) : piece;
    sent += piece.length;
    if (drop && sent >= length / 2) {
      ctx.log(`fault: dropping the connection halfway through chunk ${index}`);
      source.destroy();
      res.socket?.destroy();
      return;
    }
    if (!res.write(outgoing)) await once(res, 'drain');
  }
  res.end();
  record.chunkSha256[index] = hash.digest('hex');
  await ctx.transfers.save(record);
}

async function finishDownload(ctx: RouteContext, res: http.ServerResponse, record: DownloadRecord): Promise<void> {
  ctx.tokens.revokeTransfer(record.id);
  await ctx.transfers.remove(record.id);
  ctx.log(`download ${record.id.slice(0, 8)} finished (${record.size} bytes)`);
  sendJson(res, 200, { size: record.size });
}

// Dispatch ----------------------------------------------------------------------------------------

async function route(ctx: RouteContext, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const match = ROUTE.exec(new URL(req.url ?? '/', 'https://agent').pathname);
  if (!match) throw new HttpError(404, 'not_found', 'No such route.');
  const [, id = '', action, rawIndex] = match;
  const record = authorize(ctx, req, id);
  if (action === undefined && req.method === 'GET') return sendJson(res, 200, statusBody(record));
  if (rawIndex !== undefined && req.method === 'PUT') return putChunk(ctx, req, res, record, rawIndex);
  if (action === 'data' && req.method === 'GET') return getChunk(ctx, req, res, record);
  if (action === 'finish' && req.method === 'POST') {
    return record.direction === 'upload' ? finishUpload(ctx, req, res, record) : finishDownload(ctx, res, record);
  }
  throw new HttpError(405, 'method_not_allowed', `${req.method} is not allowed here.`);
}

function sendError(ctx: RouteContext, res: http.ServerResponse, error: unknown): void {
  if (error instanceof HttpError) {
    if (!res.headersSent) sendJson(res, error.status, { error: error.code, message: error.message, ...error.details });
    return;
  }
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOSPC') {
    if (!res.headersSent) sendJson(res, 507, { error: 'disk_full', message: 'The computer ran out of space.' });
    return;
  }
  if (code === 'ECONNRESET' || code === 'ERR_STREAM_PREMATURE_CLOSE' || (error as Error).message === 'aborted') return;
  ctx.log(`error: ${(error as Error).message}`);
  if (!res.headersSent) sendJson(res, 500, { error: 'internal', message: 'The agent hit an unexpected error; see its log.' });
  else res.destroy();
}

export function transferHandler(ctx: RouteContext): http.RequestListener {
  return (req, res) => {
    route(ctx, req, res).catch((error: unknown) => sendError(ctx, res, error));
  };
}

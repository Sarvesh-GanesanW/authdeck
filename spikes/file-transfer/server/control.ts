/**
 * SPIKE STAND-IN for the Noise link. In the product these are encrypted link requests from a
 * paired device (`file.offer`, `file.pull`, `file.token`); here they are plain JSON over HTTP on
 * 127.0.0.1, so the JVM and Swift clients can run without the Noise stack. The rules are the ones
 * the product keeps: the free-space check happens before anything is written, the pin travels
 * with the offer, and a token is bound to one device and one transfer.
 */
import fsp from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import { InvalidNameError, sanitizeName } from './names.ts';
import type { TokenStore } from './tokens.ts';
import {
  FREE_SPACE_RESERVE,
  freeBytes,
  isValidChunkSize,
  newTransferId,
  partFileFor,
  preallocatePart,
  type TransferStore,
} from './transfers.ts';

/** No single file over 1 TiB: a typo in a size, not a real file. */
const MAX_FILE_SIZE = 2 ** 40;

export interface ControlContext {
  tokens: TokenStore;
  transfers: TransferStore;
  receiveDir: string;
  transferPort: number;
  spkiSha256: string;
  log: (line: string) => void;
}

interface Refusal {
  status: number;
  error: string;
  message: string;
  [detail: string]: unknown;
}

const refuse = (status: number, error: string, message: string, details: Record<string, unknown> = {}): Refusal => ({ status, error, message, ...details });

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const pieces: Buffer[] = [];
  for await (const piece of req as AsyncIterable<Buffer>) pieces.push(piece);
  return pieces.length ? (JSON.parse(Buffer.concat(pieces).toString('utf8')) as Record<string, unknown>) : {};
}

function offerReply(ctx: ControlContext, transferId: string, token: string): Record<string, unknown> {
  return { transferId, token, port: ctx.transferPort, spkiSha256: ctx.spkiSha256 };
}

async function offerUpload(ctx: ControlContext, body: Record<string, unknown>): Promise<Record<string, unknown> | Refusal> {
  const { deviceId, name, size, chunkSize } = body;
  if (typeof deviceId !== 'string' || typeof name !== 'string') return refuse(400, 'bad_offer', 'Send deviceId and name.');
  if (!Number.isSafeInteger(size) || (size as number) < 0 || (size as number) > MAX_FILE_SIZE) return refuse(400, 'bad_size', 'The size is not a whole number of bytes up to 1 TiB.');
  if (!isValidChunkSize(chunkSize as number)) return refuse(400, 'bad_chunk_size', 'The chunk size must be 1–64 MiB.');
  let safeName: string;
  try {
    safeName = sanitizeName(name);
  } catch (error) {
    if (error instanceof InvalidNameError) return refuse(400, 'bad_name', error.message);
    throw error;
  }
  const free = await freeBytes(ctx.receiveDir);
  if (free < (size as number) + FREE_SPACE_RESERVE) {
    return refuse(507, 'insufficient_space', 'The computer does not have room for this file.', { needed: (size as number) + FREE_SPACE_RESERVE, free });
  }
  const id = newTransferId();
  const partFile = partFileFor(ctx.receiveDir, id);
  await preallocatePart(partFile, size as number);
  const count = Math.ceil((size as number) / (chunkSize as number));
  await ctx.transfers.add({
    id, direction: 'upload', deviceId, name: safeName, size: size as number, chunkSize: chunkSize as number,
    chunkSha256: new Array<string | null>(count).fill(null), receiveDir: ctx.receiveDir, partFile,
  });
  ctx.log(`upload ${id.slice(0, 8)} offered: ${size} bytes in ${count} chunks`);
  return { ...offerReply(ctx, id, ctx.tokens.issue({ transferId: id, deviceId })), name: safeName, chunkSize };
}

async function offerDownload(ctx: ControlContext, body: Record<string, unknown>): Promise<Record<string, unknown> | Refusal> {
  const { deviceId, path: sourcePath, chunkSize } = body;
  if (typeof deviceId !== 'string' || typeof sourcePath !== 'string') return refuse(400, 'bad_offer', 'Send deviceId and path.');
  if (!isValidChunkSize(chunkSize as number)) return refuse(400, 'bad_chunk_size', 'The chunk size must be 1–64 MiB.');
  const stats = await fsp.stat(sourcePath);
  const id = newTransferId();
  const count = Math.ceil(stats.size / (chunkSize as number));
  const name = path.basename(sourcePath);
  await ctx.transfers.add({
    id, direction: 'download', deviceId, name, size: stats.size, chunkSize: chunkSize as number,
    chunkSha256: new Array<string | null>(count).fill(null), sourcePath, sourceMtimeMs: stats.mtimeMs,
  });
  ctx.log(`download ${id.slice(0, 8)} offered: ${stats.size} bytes in ${count} chunks`);
  return { ...offerReply(ctx, id, ctx.tokens.issue({ transferId: id, deviceId })), name, size: stats.size, chunkSize };
}

function newToken(ctx: ControlContext, body: Record<string, unknown>): Record<string, unknown> | Refusal {
  const { deviceId, transferId } = body;
  const record = typeof transferId === 'string' ? ctx.transfers.get(transferId) : undefined;
  if (!record) return refuse(404, 'transfer_unknown', 'No such transfer.');
  if (record.deviceId !== deviceId) return refuse(403, 'device_mismatch', 'This transfer belongs to another device.');
  return offerReply(ctx, record.id, ctx.tokens.issue({ transferId: record.id, deviceId }));
}

function cpuStats(): Record<string, unknown> {
  const { user, system } = process.cpuUsage();
  return { cpuUserMs: user / 1000, cpuSystemMs: system / 1000, rssBytes: process.memoryUsage().rss };
}

async function dispatch(ctx: ControlContext, req: http.IncomingMessage): Promise<Record<string, unknown> | Refusal> {
  const route = `${req.method} ${req.url}`;
  if (route === 'GET /control/stats') return cpuStats();
  const body = await readBody(req);
  if (route === 'POST /control/upload-offer') return offerUpload(ctx, body);
  if (route === 'POST /control/download-offer') return offerDownload(ctx, body);
  if (route === 'POST /control/token') return newToken(ctx, body);
  return refuse(404, 'not_found', 'No such control route.');
}

export function controlHandler(ctx: ControlContext): http.RequestListener {
  return (req, res) => {
    dispatch(ctx, req)
      .then((reply) => {
        const status = typeof reply.status === 'number' ? reply.status : 200;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply));
      })
      .catch((error: unknown) => {
        ctx.log(`control error: ${(error as Error).message}`);
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'internal', message: (error as Error).message }));
      });
  };
}

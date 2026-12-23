/** `authdeck env ls`: the sets in this repo, as the agent and the person's devices know them. */
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  ENV_SOCKET_MAX_LINE_BYTES,
  ENV_SOCKET_VERSION,
  type EnvListParams,
  type EnvListResult,
  type EnvListRow,
} from '../../envSocketContract';
import { ENV_LIMITS, envFileProblemWords } from '../../envcore/types';
import { waitForAgent, type EnvCliDeps } from '../context';
import { listSetNames, setFilePath } from '../git';
import { findPlace, groundworkName } from '../place';
import { WAITING } from '../waiting';
import { clockTime, printable, shownPath } from '../words';

const HEADINGS = ['SET', 'VARS', 'MEMBERS', 'YOU', 'ON THIS COMPUTER'] as const;
/** Columns aligned to the right (the numbers). */
const RIGHT_ALIGNED = new Set([1, 2]);
const COLUMN_GAP = '  ';
/** Matches the agent's listFiles cap (agent/src/env/params.ts). */
const MAX_LS_BATCH_FILES = 64;
const UUID_PLACEHOLDER = '0'.repeat(36);
const READ_CHUNK_MAX_BYTES = 64 * 1024;
const READ_CHUNK_MIN_BYTES = 4096;
const NO_FOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const NON_BLOCK = fsConstants.O_NONBLOCK ?? 0;

type BoundedReadResult =
  | { kind: 'ok'; content: string }
  | { kind: 'problem'; problem: EnvListRow['problem'] };

interface ReadableSetFile {
  name: string;
  path: string;
  file: string;
}

export async function envLs(deps: EnvCliDeps): Promise<number> {
  const repo = await findPlace(deps);
  if (repo.groundwork) deps.stdout.write(`${groundworkName(repo.groundwork)}\n`);
  const names = await listSetNames(repo.repoRoot);
  if (names.length === 0) {
    deps.stdout.write(`There is no env set in ${repo.groundwork ? 'this project' : repo.repoRoot}. Run authdeck env init to make one.\n`);
    return 0;
  }
  const readable: ReadableSetFile[] = [];
  const localRefused: EnvListRow[] = [];
  for (const name of names) {
    const filePath = setFilePath(repo.repoRoot, name);
    const read = await readSetFileBounded(filePath);
    if (read.kind === 'problem') localRefused.push(refusedRow(name, filePath, read.problem));
    else readable.push({ name, path: filePath, file: read.content });
  }
  const { batches, oversized } = batchLsFiles(repo.repoRoot, repo.remote, readable);
  localRefused.push(...oversized);

  const agentSets: EnvListRow[] = [];
  const joinRequests: EnvListResult['joinRequests'] = [];
  const seenJoinRequests = new Set<string>();
  for (const files of batches) {
    const params: EnvListParams = { repoRoot: repo.repoRoot, remote: repo.remote, files };
    const result = await waitForAgent(deps, 'ls', params, { wording: WAITING.release, stream: deps.stderr });
    agentSets.push(...result.sets);
    for (const req of result.joinRequests) {
      const key = `${req.setName}\0${req.label}`;
      if (!seenJoinRequests.has(key)) {
        seenJoinRequests.add(key);
        joinRequests.push(req);
      }
    }
  }
  const sets = mergeRows(agentSets, localRefused);
  deps.stdout.write(lsTable({ sets, joinRequests }, repo.repoRoot));
  return 0;
}

/**
 * Reads a regular set file only up to ENV_LIMITS.fileBytes without following symlinks or blocking
 * on special files (FIFOs, directories). Oversized or non-regular files are refused locally.
 */
async function readSetFileBounded(filePath: string): Promise<BoundedReadResult> {
  const dirStat = await fs.lstat(path.dirname(filePath));
  if (!dirStat.isDirectory()) {
    return { kind: 'problem', problem: { kind: 'unreadable', line: 1, detail: "The .authdeck folder is a link, so AuthDeck won't read it." } };
  }
  const linkStat = await fs.lstat(filePath);
  if (linkStat.isSymbolicLink()) {
    return { kind: 'problem', problem: { kind: 'unreadable', line: 1, detail: "It is a link, so AuthDeck won't read it." } };
  }
  if (!linkStat.isFile()) {
    return { kind: 'problem', problem: { kind: 'unreadable', line: 1, detail: "It isn't a regular file." } };
  }
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(filePath, fsConstants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'EMLINK') {
      return { kind: 'problem', problem: { kind: 'unreadable', line: 1, detail: "It is a link, so AuthDeck won't read it." } };
    }
    if (code === 'EISDIR') {
      return { kind: 'problem', problem: { kind: 'unreadable', line: 1, detail: "It isn't a regular file." } };
    }
    throw err;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      return { kind: 'problem', problem: { kind: 'unreadable', line: 1, detail: "It isn't a regular file." } };
    }
    if (NO_FOLLOW === 0 && (await fs.lstat(filePath)).isSymbolicLink()) {
      return { kind: 'problem', problem: { kind: 'unreadable', line: 1, detail: "It is a link, so AuthDeck won't read it." } };
    }
    if (stat.size > ENV_LIMITS.fileBytes) return { kind: 'problem', problem: { kind: 'too-large', limit: 'file' } };
    const chunks: Buffer[] = [];
    let total = 0;
    const chunkSize = Math.min(Math.max(stat.size + 1, READ_CHUNK_MIN_BYTES), READ_CHUNK_MAX_BYTES);
    while (total <= ENV_LIMITS.fileBytes) {
      const remaining = ENV_LIMITS.fileBytes + 1 - total;
      const buf = Buffer.allocUnsafe(Math.min(chunkSize, remaining));
      const { bytesRead } = await handle.read(buf, 0, buf.length, total);
      if (bytesRead === 0) break;
      chunks.push(buf.subarray(0, bytesRead));
      total += bytesRead;
    }
    if (total > ENV_LIMITS.fileBytes) return { kind: 'problem', problem: { kind: 'too-large', limit: 'file' } };
    return { kind: 'ok', content: Buffer.concat(chunks, total).toString('utf8') };
  } finally {
    await handle.close();
  }
}

function refusedRow(name: string, filePath: string, problem: EnvListRow['problem']): EnvListRow {
  return {
    name,
    setId: null,
    path: filePath,
    variables: 0,
    members: 0,
    yourRole: null,
    grantEndsAt: null,
    problem,
  };
}

function tooLargeRow(name: string, filePath: string): EnvListRow {
  return refusedRow(name, filePath, { kind: 'too-large', limit: 'file' });
}

/** Splits readable files into socket-sized batches so ls never exceeds ENV_SOCKET_MAX_LINE_BYTES or the agent's file-count cap. */
function batchLsFiles(
  repoRoot: string,
  remote: string | null,
  entries: readonly ReadableSetFile[],
): { batches: { path: string; file: string }[][]; oversized: EnvListRow[] } {
  const baseBytes = Buffer.byteLength(
    JSON.stringify({ v: ENV_SOCKET_VERSION, id: UUID_PLACEHOLDER, method: 'ls', params: { repoRoot, remote, files: [] } }),
    'utf8',
  );
  const batches: { path: string; file: string }[][] = [];
  const oversized: EnvListRow[] = [];
  let current: { path: string; file: string }[] = [];
  let currentBytes = baseBytes;

  for (const entry of entries) {
    const wire = { path: entry.path, file: entry.file };
    const entryBytes = Buffer.byteLength(JSON.stringify(wire), 'utf8');
    if (baseBytes + entryBytes > ENV_SOCKET_MAX_LINE_BYTES) {
      oversized.push(tooLargeRow(entry.name, entry.path));
      continue;
    }
    const separatorBytes = current.length === 0 ? 0 : 1;
    if (current.length > 0 && (current.length >= MAX_LS_BATCH_FILES || currentBytes + separatorBytes + entryBytes > ENV_SOCKET_MAX_LINE_BYTES)) {
      batches.push(current);
      current = [];
      currentBytes = baseBytes;
    }
    currentBytes += (current.length === 0 ? 0 : 1) + entryBytes;
    current.push(wire);
  }
  if (current.length > 0) batches.push(current);
  return { batches, oversized };
}

function mergeRows(agentSets: readonly EnvListRow[], localRefused: readonly EnvListRow[]): EnvListRow[] {
  if (localRefused.length === 0) return [...agentSets];
  const merged = [...agentSets];
  for (const row of localRefused) {
    const at = merged.findIndex((existing) => existing.name > row.name);
    if (at < 0) merged.push(row);
    else merged.splice(at, 0, row);
  }
  return merged;
}

/** The table and the join requests line, as the design prints them. */
export function lsTable(result: EnvListResult, repoRoot: string): string {
  const rows = result.sets.map((row) => [printable(row.name), String(row.variables), String(row.members), row.yourRole ?? '-', onThisComputer(row, repoRoot)]);
  const widths = HEADINGS.map((heading, column) => Math.max(heading.length, ...rows.map((row) => row[column]!.length)));
  const format = (cells: readonly string[]) =>
    cells
      .map((cell, column) => (RIGHT_ALIGNED.has(column) ? cell.padStart(widths[column]!) : column === cells.length - 1 ? cell : cell.padEnd(widths[column]!)))
      .join(COLUMN_GAP)
      .trimEnd();
  const lines = [format(HEADINGS), ...rows.map(format)];
  const requests = joinRequestsLine(result.joinRequests);
  if (requests) lines.push(requests);
  return `${lines.join('\n')}\n`;
}

function onThisComputer(row: EnvListRow, repoRoot: string): string {
  if (row.problem) {
    const words = envFileProblemWords(row.problem, { file: shownPath(repoRoot, row.path), set: row.name, where: 'computer' });
    return `refused: ${words.title}`;
  }
  if (row.yourRole === null) return 'not a member';
  return row.grantEndsAt === null ? 'asks each time' : `allowed until ${clockTime(row.grantEndsAt)}`;
}

/** "1 join request waiting: Chen Wei (iPhone 16) for acme-api". */
function joinRequestsLine(requests: EnvListResult['joinRequests']): string | null {
  if (requests.length === 0) return null;
  const who = requests.map(({ label, setName }) => `${personAndDevice(label)} for ${printable(setName)}`).join(', ');
  return `${requests.length} join request${requests.length === 1 ? '' : 's'} waiting: ${who}`;
}

/** "Chen Wei · iPhone 16" → "Chen Wei (iPhone 16)". */
function personAndDevice(label: string): string {
  const [person, device] = printable(label).split(' · ');
  return device ? `${person} (${device})` : person!;
}

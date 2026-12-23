/**
 * `authdeck send <file>... [--device <name>]`: offers files to a phone or tablet through the
 * running agent and shows their progress until each has arrived or ended. Status goes to stderr,
 * one result line per file to stdout (✔) or stderr (✗).
 */
import fs from 'node:fs/promises';

import { ENV_EXIT, type SendFileProgress, type SendProgress, type SendResult } from '../../envSocketContract';
import { formatBytes, formatRate, percentDone, timeLeftWords } from '../../transfer/progressWords';
import { callAgent, resolveFromCwd, type EnvCliDeps, type EnvCliOutput } from '../context';
import { EnvCliCancelled, EnvCliFailure } from '../failure';
import { printable } from '../words';

const CLEAR_LINE = '\r\x1b[2K';
/** The terminal line is redrawn at most this often, however often progress comes. */
const REDRAW_MS = 200;

export interface SendCommand {
  paths: string[];
  device: string | null;
}

export async function send(deps: EnvCliDeps, command: SendCommand): Promise<number> {
  const paths = await Promise.all(command.paths.map((file) => checkedFile(deps, file)));
  const status = new SendStatus(deps.stderr, deps.now);
  let result: SendResult;
  try {
    result = await callAgent(deps, 'send', { paths, device: command.device }, (progress) => {
      if (progress.stage === 'sending') status.update(progress, deps.stdout);
    });
  } catch (err) {
    status.clear();
    if (err instanceof EnvCliCancelled) {
      deps.stderr.write('\n✗ Stopped. Files the device had not taken yet were withdrawn.\n');
      return err.exitCode;
    }
    throw err;
  }
  status.clear();
  for (const file of result.files) status.finish(file, printable(result.device), deps.stdout);
  return exitCodeFor(result.files);
}

/** The worst ending decides: declined (77) over not taken or cancelled (75) over done (0). */
export function exitCodeFor(files: readonly SendFileProgress[]): number {
  if (files.some((file) => file.state === 'declined')) return ENV_EXIT.denied;
  if (files.some((file) => file.state !== 'done')) return ENV_EXIT.noAnswer;
  return ENV_EXIT.ok;
}

/** Resolves a path from the folder the command runs in, and refuses one that isn't a readable file. */
async function checkedFile(deps: EnvCliDeps, file: string): Promise<string> {
  const resolved = resolveFromCwd(deps, file);
  const stats = await fs.stat(resolved).catch(() => null);
  if (!stats) throw new EnvCliFailure({ code: 'not-a-file', path: file, reason: 'missing' });
  if (!stats.isFile()) throw new EnvCliFailure({ code: 'not-a-file', path: file, reason: stats.isDirectory() ? 'folder' : 'unreadable' });
  await fs.access(resolved, fs.constants.R_OK).catch(() => {
    throw new EnvCliFailure({ code: 'not-a-file', path: file, reason: 'unreadable' });
  });
  return resolved;
}

/** "photo.jpg  42% · 12.3 MB of 29.1 MB · 48.2 MB/s · 0:01 left", or why it waits. */
export function statusWords(progress: SendProgress): string {
  const { file } = progress;
  const name = printable(file.name);
  const device = printable(progress.device);
  if (file.state === 'waiting') {
    return progress.connected ? `Waiting for ${device} to take ${name}…` : `Waiting for ${device} to connect, to send ${name}…`;
  }
  const parts = [`${name}  ${percentDone(file.bytesDone, file.size)}%`, `${formatBytes(file.bytesDone)} of ${formatBytes(file.size)}`];
  if (file.bytesPerSecond > 0) parts.push(formatRate(file.bytesPerSecond));
  const left = timeLeftWords(file.size - file.bytesDone, file.bytesPerSecond);
  if (left) parts.push(left);
  return parts.join(' · ');
}

/** The result line for one file. */
export function resultLine(file: SendFileProgress, device: string): { ok: boolean; text: string } {
  const name = printable(file.name);
  switch (file.state) {
    case 'done':
      return { ok: true, text: `✔ Sent ${name} to ${device} (${formatBytes(file.size)}).` };
    case 'declined':
      return { ok: false, text: `✗ ${device} declined ${name}.` };
    case 'expired':
      return { ok: false, text: `✗ ${device} didn't take ${name} within 10 minutes. Open AuthDeck on it, then send it again.` };
    case 'cancelled':
      return { ok: false, text: `✗ ${name} was cancelled before it arrived.` };
    case 'changed':
      return { ok: false, text: `✗ ${name} changed on this computer before ${device} took it. Send it again.` };
    case 'waiting':
    case 'sending':
      return { ok: false, text: `✗ ${name} did not arrive.` };
  }
}

/**
 * The status line. On a terminal it is redrawn in place; elsewhere (a pipe, a log) a line is
 * written only when a file changes state, so logs stay short.
 */
class SendStatus {
  private shown: string | null = null;
  private lastDrawAt = -Infinity;
  private readonly states = new Map<number, SendFileProgress['state']>();
  private readonly finished = new Set<number>();

  constructor(
    private readonly stream: EnvCliOutput,
    private readonly now: () => number,
  ) {}

  update(progress: SendProgress, results: EnvCliOutput): void {
    const { file } = progress;
    const changedState = this.states.get(file.index) !== file.state;
    this.states.set(file.index, file.state);
    if (resultStates.has(file.state)) {
      this.clear();
      this.finish(file, printable(progress.device), results);
      return;
    }
    const text = statusWords(progress);
    if (!this.stream.isTTY) {
      if (changedState) this.stream.write(`${text}\n`);
      return;
    }
    if (!changedState && this.now() - this.lastDrawAt < REDRAW_MS) return;
    this.lastDrawAt = this.now();
    this.shown = text;
    this.stream.write(`${CLEAR_LINE}${text}`);
  }

  /** Prints a file's result once, whether it came as progress or in the reply. */
  finish(file: SendFileProgress, device: string, results: EnvCliOutput): void {
    if (this.finished.has(file.index)) return;
    this.finished.add(file.index);
    const line = resultLine(file, device);
    (line.ok ? results : this.stream).write(`${line.text}\n`);
  }

  clear(): void {
    if (this.shown !== null && this.stream.isTTY) this.stream.write(CLEAR_LINE);
    this.shown = null;
  }
}

const resultStates: ReadonlySet<SendFileProgress['state']> = new Set(['done', 'declined', 'expired', 'cancelled', 'changed']);

/**
 * Where the `authdeck` command finds the running agent.
 *
 * On a Mac and on Linux that is a socket in the AuthDeck folder, which only its owner can open. A
 * Windows pipe has no folder: every account on the computer sees the names of all pipes, and a free
 * name goes to whoever takes it first. Under a fixed name another person signed in on the same
 * computer could wait for the command before the agent does, and get the variables of a push. So
 * the agent makes up a new name at every start and writes it, with its process id, into the
 * AuthDeck folder, which lies in the person's own profile. The command looks there.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { processAlive } from './config';
import { renameOver } from './files';

const PIPE_FILE = 'agent.pipe';
const PIPE_NAME = /^\\\\\.\\pipe\\authdeck-[\w.-]{1,120}$/;

/** The socket an agent that starts now listens on. */
export function newEnvSocketPath(home: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return `\\\\.\\pipe\\authdeck-agent-${crypto.randomBytes(16).toString('hex')}`;
  return path.join(home, 'agent.sock');
}

/** The socket of the agent that runs now. Without one, a path on which nobody listens. */
export function envSocketPath(home: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return announcedPipe(home) ?? path.join(home, `${PIPE_FILE}.none`);
  return path.join(home, 'agent.sock');
}

/** The pipe the agent of this folder listens on; null when it is gone, even if it left the file behind. */
export function announcedPipe(home: string): string | null {
  try {
    const { pid, pipe } = JSON.parse(fs.readFileSync(path.join(home, PIPE_FILE), 'utf8')) as { pid?: unknown; pipe?: unknown };
    const isRunning = typeof pid === 'number' && Number.isInteger(pid) && pid > 0 && processAlive(pid);
    return isRunning && typeof pipe === 'string' && PIPE_NAME.test(pipe) ? pipe : null;
  } catch {
    return null;
  }
}

export function announcePipe(home: string, pipe: string): void {
  const file = path.join(home, PIPE_FILE);
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.mkdirSync(home, { recursive: true });
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ pid: process.pid, pipe })}\n`, { flag: 'wx' });
    renameOver(temp, file);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

/** Takes the name back, unless another agent has written its own since. */
export function withdrawPipe(home: string, pipe: string): void {
  if (announcedPipe(home) === pipe) fs.rmSync(path.join(home, PIPE_FILE), { force: true, maxRetries: 5, retryDelay: 10 });
}

/**
 * Where the `authdeck` command finds the running agent.
 *
 * On a Mac and on Linux that is a socket in the AuthDeck folder, which only its owner can open. A
 * Windows pipe has no folder: every account on the computer sees the names of all pipes, and a free
 * name goes to whoever takes it first. Under a fixed name another person signed in on the same
 * computer could wait for the command before the agent does, and get the variables of a push. So
 * the agent makes up a new name and a key at every start and writes them, with its process id, into
 * the AuthDeck folder, which lies in the person's own profile. The command looks there.
 *
 * The name alone is not enough: it is in plain sight while the agent runs, and after a crash the
 * file stays behind and the name is free. So the command first sends a random challenge, and says
 * more only to a listener that answers with the proof that it knows the key (askForProof).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type net from 'node:net';
import path from 'node:path';
import { processAlive } from './config';
import { renameOver } from './files';

const PIPE_FILE = 'agent.pipe';
const PIPE_NAME = /^\\\\\.\\pipe\\authdeck-[\w.-]{1,120}$/;
const PIPE_KEY = /^[0-9a-f]{64}$/;
/** The agent answers a challenge at once; a listener that doesn't is not the agent. */
const PROOF_TIMEOUT_MS = 5000;
const MAX_PROOF_LINE = 200;

/** Where the command finds the agent, and the key it has to know there (null where the folder itself guards the socket). */
export interface EnvSocketPlace {
  socketPath: string;
  pipeKey: string | null;
}

/** The socket an agent that starts now listens on. */
export function newEnvSocketPath(home: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return `\\\\.\\pipe\\authdeck-agent-${crypto.randomBytes(16).toString('hex')}`;
  return path.join(home, 'agent.sock');
}

/** The socket of the agent that runs now. Without one, a path on which nobody listens. */
export function envSocketPlace(home: string, platform: NodeJS.Platform): EnvSocketPlace {
  if (platform !== 'win32') return { socketPath: path.join(home, 'agent.sock'), pipeKey: null };
  const announced = announcedPipe(home);
  return announced ? { socketPath: announced.pipe, pipeKey: announced.key } : { socketPath: path.join(home, `${PIPE_FILE}.none`), pipeKey: null };
}

export const envSocketPath = (home: string, platform: NodeJS.Platform): string => envSocketPlace(home, platform).socketPath;

/** The pipe the agent of this folder listens on; null when its process is gone, even if it left the file behind. */
export function announcedPipe(home: string): { pipe: string; key: string } | null {
  try {
    const { pid, pipe, key } = JSON.parse(fs.readFileSync(path.join(home, PIPE_FILE), 'utf8')) as { pid?: unknown; pipe?: unknown; key?: unknown };
    const isRunning = typeof pid === 'number' && Number.isInteger(pid) && pid > 0 && processAlive(pid);
    return isRunning && typeof pipe === 'string' && PIPE_NAME.test(pipe) && typeof key === 'string' && PIPE_KEY.test(key) ? { pipe, key } : null;
  } catch {
    return null;
  }
}

export const newPipeKey = (): string => crypto.randomBytes(32).toString('hex');

/** The agent's answer to a challenge. */
export function pipeProof(key: string, challenge: string): string {
  return crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(`authdeck-pipe-1\n${challenge}`).digest('hex');
}

/** The challenge in a line the command sent, or null when it is no challenge. */
export function challengeIn(line: string): string | null {
  if (line.length > MAX_PROOF_LINE) return null;
  try {
    const { prove } = JSON.parse(line) as { prove?: unknown };
    return typeof prove === 'string' && PIPE_KEY.test(prove) ? prove : null;
  } catch {
    return null;
  }
}

/** Whether whoever listens at the other end of an open connection knows the key. Says nothing but the challenge. */
export function askForProof(socket: net.Socket, key: string): Promise<boolean> {
  const challenge = newPipeKey();
  return new Promise((resolve) => {
    let heard = '';
    const done = (proved: boolean) => {
      clearTimeout(timer);
      socket.off('data', onData).off('close', onEnd).off('error', onEnd);
      resolve(proved);
    };
    const onEnd = () => done(false);
    const onData = (chunk: Buffer) => {
      heard += chunk.toString('latin1');
      const end = heard.indexOf('\n');
      if (end < 0) return heard.length > MAX_PROOF_LINE ? done(false) : undefined;
      done(heard.slice(0, end) === JSON.stringify({ proof: pipeProof(key, challenge) }));
    };
    const timer = setTimeout(onEnd, PROOF_TIMEOUT_MS);
    socket.on('data', onData).on('close', onEnd).on('error', onEnd);
    socket.write(`${JSON.stringify({ prove: challenge })}\n`);
  });
}

export function announcePipe(home: string, pipe: string, key: string): void {
  const file = path.join(home, PIPE_FILE);
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.mkdirSync(home, { recursive: true });
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ pid: process.pid, pipe, key })}\n`, { flag: 'wx' });
    renameOver(temp, file);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

/** Takes the name back, unless another agent has written its own since. */
export function withdrawPipe(home: string, pipe: string): void {
  if (announcedPipe(home)?.pipe === pipe) fs.rmSync(path.join(home, PIPE_FILE), { force: true, maxRetries: 5, retryDelay: 10 });
}

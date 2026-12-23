// Shared helpers for the spike's bench and reliability scripts: start the server, run a client, read stats.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const spikeDir = path.resolve(here, '..');
export const repoDir = path.resolve(spikeDir, '../..');
export const scratch = path.join(repoDir, '.t');
export const clients = {
  kotlin: path.join(spikeDir, 'kotlin-client/build/install/ft-kotlin-client/bin/ft-kotlin-client'),
  swift: path.join(spikeDir, 'swift-client/ftclient'),
};
const JAVA_HOME = '/opt/homebrew/opt/openjdk@21';
const SERVER_READY = /control port/;

/** Starts the spike server; resolves once both ports listen. */
export function startServer({ home, receiveDir, port, controlPort, env = {}, extraArgs = [] }) {
  fs.mkdirSync(receiveDir, { recursive: true });
  const child = spawn(process.execPath, [
    path.join(spikeDir, 'server/main.ts'), '--home', home, '--receive-dir', receiveDir,
    '--port', String(port), '--control-port', String(controlPort), ...extraArgs,
  ], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.logLines = [];
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (data) => {
      child.logLines.push(...data.toString().trim().split('\n'));
      if (SERVER_READY.test(data.toString())) resolve(child);
    });
    child.stderr.on('data', (data) => child.logLines.push(data.toString()));
    child.on('exit', (code) => reject(new Error(`server exited early (${code}): ${child.logLines.join('\n')}`)));
  });
}

export async function stopServer(child, signal = 'SIGTERM') {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill(signal);
  await exited;
}

/** Runs a client to completion; resolves with its last JSON line and exit code. */
export function runClient(client, args, { onStderr } = {}) {
  const child = spawn(clients[client], args, { env: { ...process.env, JAVA_HOME }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (data) => { stdout += data; });
  child.stderr.on('data', (data) => { stderr += data; onStderr?.(data.toString(), child); });
  const done = new Promise((resolve) => child.on('exit', (code, signal) => {
    const line = stdout.trim().split('\n').filter(Boolean).pop() ?? '{}';
    let reply;
    try { reply = JSON.parse(line); } catch { reply = { ok: false, raw: line }; }
    resolve({ code, signal, reply, stderr });
  }));
  return { child, done };
}

export async function controlRequest(controlPort, route, body) {
  const response = await fetch(`http://127.0.0.1:${controlPort}${route}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

export async function serverCpuMs(controlPort) {
  const { body } = await controlRequest(controlPort, '/control/stats');
  return body.cpuUserMs + body.cpuSystemMs;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

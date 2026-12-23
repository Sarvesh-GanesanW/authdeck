/**
 * Many processes changing agent.json at once, each round starting from a lock someone left behind.
 * No writer may give up, no two may hold the lock, no change may be lost.
 * AUTHDECK_LOCK_STORM=20x100 runs the long version: 20 processes, 100 rounds.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, it } from 'node:test';
import { loadConfig, updateConfig } from '../src/config';

const [PROCESSES, ROUNDS] = (process.env.AUTHDECK_LOCK_STORM ?? '8x12').split('x').map(Number) as [number, number];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-storm-'));
after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const CONFIG = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'config.ts')).href;
/** One writer: every round it waits for the start sign, adds a device, then keeps reading until the round is over. */
const WRITER = `
  import fs from 'node:fs';
  import { loadConfig, updateConfig } from ${JSON.stringify(CONFIG)};
  const { STORM: root, HOME_DIR: home, ME: me } = process.env;
  const rounds = Number(process.env.ROUNDS);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (let round = 0; round < rounds; round++) {
    while (!fs.existsSync(root + '/go-' + round)) Atomics.wait(nap, 0, 0, 1);
    let result = 'ok';
    try {
      updateConfig(home, (c) => {
        try {
          fs.closeSync(fs.openSync(root + '/inside', 'wx'));
        } catch (err) {
          let since = '?';
          try { since = Math.round(Date.now() - fs.statSync(root + '/inside').mtimeMs); } catch {}
          result = 'two at once: ' + err.code + ', the other has been in for ' + since + ' ms';
        }
        const until = performance.now() + 2;
        while (performance.now() < until);
        c.devices.push({ deviceId: me, deviceName: me, pairedAt: '', lastSeenAt: '' });
        fs.rmSync(root + '/inside', { force: true });
      });
    } catch (err) {
      result = 'gave up: ' + (err.code ?? '') + ' ' + err.message;
    }
    fs.writeFileSync(root + '/done-' + round + '-' + me, result);
    while (!fs.existsSync(root + '/go-' + (round + 1))) {
      try {
        loadConfig(home);
      } catch (err) {
        fs.writeFileSync(root + '/reader-' + round + '-' + me, String(err.code ?? '') + ' ' + err.message);
      }
      Atomics.wait(nap, 0, 0, 3);
    }
  }`;

/** What a writer that is gone leaves: named by a dead process, by text of an old version, or held too long by a live one. */
function leaveLock(lock: string, round: number, deadPid: number): void {
  const old = new Date(Date.now() - 60_000);
  if (round % 4 === 3) return;
  fs.writeFileSync(lock, [JSON.stringify({ pid: deadPid, nonce: `n${round}` }), '99999999', JSON.stringify({ pid: process.pid, nonce: `n${round}` })][round % 4]!);
  if (round % 4 !== 0) fs.utimesSync(lock, old, old);
}

it(`${PROCESSES} processes at once, ${ROUNDS} rounds: nobody gives up, never two at once, nothing is lost`, async (t) => {
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  loadConfig(home);
  const lock = path.join(home, 'agent.json.lock');
  const gone = spawn(process.execPath, ['-e', '0']);
  await new Promise((resolve) => gone.on('exit', resolve));

  const errors: string[] = [];
  const writers = Array.from({ length: PROCESSES }, (_, i) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', WRITER], {
      env: { ...process.env, STORM: root, HOME_DIR: home, ME: `w${i}`, ROUNDS: String(ROUNDS) },
      cwd: path.join(import.meta.dirname, '..'),
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk.toString()));
    return { child, ended: new Promise<void>((resolve) => child.on('close', () => resolve())) };
  });
  const problems: string[] = [];
  try {
    for (let round = 0; round < ROUNDS; round++) {
      updateConfig(home, (c) => (c.devices = []));
      leaveLock(lock, round, gone.pid!);
      fs.writeFileSync(path.join(root, `go-${round}`), '');
      const done = (i: number) => path.join(root, `done-${round}-w${i}`);
      const deadline = Date.now() + 60_000;
      const isOver = () => writers.every((_, i) => fs.existsSync(done(i)) && fs.statSync(done(i)).size > 0);
      while (!isOver()) {
        if (Date.now() > deadline || errors.length > 0) assert.fail(`round ${round} did not end: ${errors.join('')}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      for (let i = 0; i < PROCESSES; i++) {
        const result = fs.readFileSync(done(i), 'utf8');
        if (result !== 'ok') problems.push(`round ${round}, w${i}: ${result}`);
      }
      const written = loadConfig(home).devices.length;
      if (written !== PROCESSES) problems.push(`round ${round}: ${written} of ${PROCESSES} changes are there`);
    }
    fs.writeFileSync(path.join(root, `go-${ROUNDS}`), '');
  } catch (err) {
    for (const { child } of writers) child.kill();
    throw err;
  } finally {
    await Promise.all(writers.map((writer) => writer.ended));
  }
  for (const name of fs.readdirSync(root)) if (name.startsWith('reader-')) problems.push(`${name}: ${fs.readFileSync(path.join(root, name), 'utf8')}`);
  t.diagnostic(`${problems.length} problems`);
  assert.deepEqual(problems.slice(0, 20), []);
  assert.deepEqual(fs.readdirSync(home).filter((name) => name !== 'agent.json'), [], 'nothing is left behind');
});

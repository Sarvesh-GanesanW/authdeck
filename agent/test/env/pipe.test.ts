/**
 * The pipe of the `authdeck` command on Windows. Every account on the computer sees the names of all
 * pipes, and an agent that crashed leaves its name in the AuthDeck folder. Another person signed in
 * could take that name and wait for the next push. So the listener has to prove that it knows the
 * key beside the name before the command says a word.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { EnvSocketServer } from '../../src/env/socketServer';
import { askAgent } from '../../src/envcli/socket';
import { EnvCliFailure } from '../../src/envcli/failure';
import { envSocketPlace, newEnvSocketPath } from '../../src/envSocketPath';

const skip = process.platform !== 'win32' && 'pipes are on Windows only';
const homes: string[] = [];
after(() => homes.forEach((home) => fs.rmSync(home, { recursive: true, force: true })));

const tempHome = () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-pipe-'));
  homes.push(home);
  return home;
};

const SECRET = 'made-up-database-password';
const push = (home: string) =>
  askAgent('push', { values: [{ name: 'DATABASE_URL', value: SECRET }] } as never, { ...envSocketPlace(home, 'win32'), requestId: crypto.randomUUID(), signal: AbortSignal.timeout(20_000), onProgress: () => {} });
const code = (err: unknown) => (err instanceof EnvCliFailure ? err.error.code : String(err));

/** An agent that is gone left this behind; its number belongs to another program by now. */
function leftBehind(home: string): string {
  const pipe = newEnvSocketPath(home, 'win32');
  fs.writeFileSync(path.join(home, 'agent.pipe'), JSON.stringify({ pid: process.pid, pipe, key: crypto.randomBytes(32).toString('hex') }));
  return pipe;
}

/** Somebody else's program on that name. It says whatever `answer` makes of what it hears. */
async function foreign(pipe: string, answer: (heard: string) => string | null) {
  const heard: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      heard.push(chunk.toString('utf8'));
      const line = answer(heard.at(-1)!);
      if (line !== null) socket.write(line);
    });
  });
  await new Promise<void>((resolve) => server.listen(pipe, resolve));
  return {
    heard,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const realServer = (home: string, handled: unknown[] = []) =>
  new EnvSocketServer({ home, socketPath: newEnvSocketPath(home, 'win32'), platform: 'win32', agentVersion: '0', log: () => {}, handle: async (request) => (handled.push(request.params), { by: 'Phone', fileHash: 'x', added: [], changed: [], removed: [] }) });

describe('the pipe of the command', { skip }, () => {
  it('a program that took the name of an agent that is gone never hears the request', async () => {
    const answers: ((heard: string) => string | null)[] = [
      () => '{"proof":"AAAA"}\n',
      (heard) => heard,
      (heard) => `${JSON.stringify({ proof: (JSON.parse(heard) as { prove?: string }).prove ?? null })}\n`,
      () => `{"proof":"${'x'.repeat(100_000)}`,
      () => 'not json\n',
    ];
    for (const answer of answers) {
      const home = tempHome();
      const taker = await foreign(leftBehind(home), answer);
      await assert.rejects(push(home), (err) => code(err) === 'agent-unavailable');
      assert.doesNotMatch(taker.heard.join(''), new RegExp(`${SECRET}|DATABASE_URL|push`));
      await taker.close();
    }
  });

  it('one that says nothing holds the command up for seconds only', async () => {
    const home = tempHome();
    const taker = await foreign(leftBehind(home), () => null);
    const from = Date.now();
    await assert.rejects(push(home), (err) => code(err) === 'agent-unavailable');
    assert.ok(Date.now() - from < 15_000);
    await taker.close();
  });

  it('nor can it keep the agent from starting', async () => {
    const home = tempHome();
    const taker = await foreign(leftBehind(home), () => '{"proof":"AAAA"}\n');
    const handled: unknown[] = [];
    const server = realServer(home, handled);
    await server.listen();
    assert.equal((await push(home)).by, 'Phone');
    assert.deepEqual(handled, [{ values: [{ name: 'DATABASE_URL', value: SECRET }] }]);
    // Two agents over one folder are still one too many.
    await assert.rejects(realServer(home).listen(), /Another AuthDeck Agent is already/);
    await server.close();
    await assert.rejects(push(home), (err) => code(err) === 'agent-unavailable');
    await taker.close();
  });

  it('the key is new at every start, and an agent with another one is not believed', async () => {
    const home = tempHome();
    const file = path.join(home, 'agent.pipe');
    const keys = new Set<string>();
    for (let i = 0; i < 2; i++) {
      const server = realServer(home);
      await server.listen();
      const written = JSON.parse(fs.readFileSync(file, 'utf8')) as { key: string };
      assert.match(written.key, /^[0-9a-f]{64}$/);
      keys.add(written.key);
      fs.writeFileSync(file, JSON.stringify({ ...written, key: '0'.repeat(64) }));
      await assert.rejects(push(home), (err) => code(err) === 'agent-unavailable');
      fs.writeFileSync(file, JSON.stringify(written));
      assert.equal((await push(home)).by, 'Phone');
      await server.close();
    }
    assert.equal(keys.size, 2);
  });
});

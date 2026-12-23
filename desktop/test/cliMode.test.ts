import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, it } from 'node:test';
import { buildSync } from 'esbuild';
import { CLI_SCRIPT } from '../src/main/cliPath.ts';

interface CliModeExports {
  runCliMode(args: string[]): Promise<void>;
  flushed(stream: Writable): Promise<void>;
}

function loadCliMode(dirname: string) {
  const entry = path.resolve(import.meta.dirname, '../src/main/cliMode.ts');
  const bundled = buildSync({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
  });
  const code = bundled.outputFiles[0]!.text;
  const realRequire = createRequire(entry);
  let exitCode: number | null = null;
  let dockHidden = false;
  let hwDisabled = false;
  const electronStub = {
    app: {
      dock: { hide: () => { dockHidden = true; } },
      disableHardwareAcceleration: () => { hwDisabled = true; },
      exit: (codeArg: number) => { exitCode = codeArg; },
    },
  };
  const customRequire = (id: string) => (id === 'electron' ? electronStub : realRequire(id));
  const mod: { exports: unknown } = { exports: {} };
  new Function('exports', 'require', 'module', '__filename', '__dirname', code)(
    mod.exports,
    customRequire,
    mod,
    path.join(dirname, 'main.cjs'),
    dirname,
  );
  return {
    ...(mod.exports as CliModeExports),
    state: () => ({ exitCode, dockHidden, hwDisabled }),
  };
}

describe('cliMode flushed()', () => {
  const { flushed } = loadCliMode(os.tmpdir());

  it('resolves after draining a healthy stream and leaves no listeners behind', async () => {
    const stream = new Writable({
      write(_chunk, _encoding, callback) {
        setImmediate(callback);
      },
    });
    await flushed(stream);
    assert.equal(stream.listenerCount('error'), 0);
    assert.equal(stream.listenerCount('close'), 0);
  });

  it('resolves immediately for already destroyed, ended, or errored streams', async () => {
    const destroyed = new Writable({ write(_c, _e, cb) { cb(); } });
    destroyed.destroy();
    await flushed(destroyed);

    const ended = new Writable({ write(_c, _e, cb) { cb(); } });
    ended.end();
    await flushed(ended);

    const errored = new Writable({ write(_c, _e, cb) { cb(); } });
    errored.on('error', () => {});
    errored.destroy(Object.assign(new Error('EPIPE'), { code: 'EPIPE' }));
    await flushed(errored);
  });

  it('handles synchronous and asynchronous EPIPE errors without hanging or throwing uncaught errors', async () => {
    const syncPipe = new Writable({
      write(_c, _e, cb) {
        cb(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      },
    });
    await flushed(syncPipe);

    const asyncPipe = new Writable({
      write(_c, _e, cb) {
        setTimeout(() => cb(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })), 5);
      },
    });
    await flushed(asyncPipe);

    // Let deferred nextTick/setImmediate cleanup settle without triggering uncaught errors.
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(syncPipe.listenerCount('error'), 0);
    assert.equal(asyncPipe.listenerCount('error'), 0);
  });

  it('resolves if the stream is destroyed mid-write or write() throws synchronously', async () => {
    const midDestroy = new Writable({
      write() {
        setImmediate(() => this.destroy());
      },
    });
    await flushed(midDestroy);

    const throwing = new Writable({ write(_c, _e, cb) { cb(); } });
    throwing.write = (() => {
      throw new Error('broken stream');
    }) as typeof throwing.write;
    await flushed(throwing);
  });
});

describe('cliMode runCliMode()', () => {
  it('loads authdeck.cjs from __dirname (inside app.asar), never from resources/cli', async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-climode-'));
    const asarOut = path.join(temp, 'app.asar.out');
    const resourcesCli = path.join(temp, 'resources', 'cli');
    fs.mkdirSync(asarOut, { recursive: true });
    fs.mkdirSync(resourcesCli, { recursive: true });

    const markerFile = path.join(temp, 'ran.json');
    fs.writeFileSync(
      path.join(asarOut, CLI_SCRIPT),
      `const fs = require('node:fs');
       fs.writeFileSync(${JSON.stringify(markerFile)}, JSON.stringify({ argv: process.argv.slice(2), script: process.argv[1] }));
       exports.finished = Promise.resolve(42);`,
    );
    fs.writeFileSync(
      path.join(resourcesCli, CLI_SCRIPT),
      `throw new Error('must never load unverified script from resources/cli');`,
    );

    const previousArgv = process.argv;
    const previousResourcesPath = process.resourcesPath;
    Object.defineProperty(process, 'resourcesPath', { value: path.join(temp, 'resources'), configurable: true });
    try {
      const cliMode = loadCliMode(asarOut);
      await cliMode.runCliMode(['env', 'ls']);
      assert.deepEqual(cliMode.state(), { exitCode: 42, dockHidden: true, hwDisabled: true });
      const ran = JSON.parse(fs.readFileSync(markerFile, 'utf8')) as { argv: string[]; script: string };
      assert.deepEqual(ran.argv, ['env', 'ls']);
      assert.equal(ran.script, path.join(asarOut, CLI_SCRIPT));
    } finally {
      process.argv = previousArgv;
      Object.defineProperty(process, 'resourcesPath', { value: previousResourcesPath, configurable: true });
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});

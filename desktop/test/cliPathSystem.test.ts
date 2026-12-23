import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildSync } from 'esbuild';
import { CLI_SCRIPT, cliPathState, linuxLauncher, type CliLayout, type CliSystem } from '../src/main/cliPath.ts';

interface CliPathSystemExports {
  WRITE_USER_PATH: string;
  cliSystem: CliSystem;
  cliLayout(platform: CliLayout['platform']): CliLayout | null;
}

function loadCliPathSystem(options: { isPackaged?: boolean; dirname?: string } = {}): CliPathSystemExports {
  const entry = path.resolve(import.meta.dirname, '../src/main/cliPathSystem.ts');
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
  const electronStub = { app: { isPackaged: options.isPackaged ?? true } };
  const customRequire = (id: string) => (id === 'electron' ? electronStub : realRequire(id));
  const mod: { exports: unknown } = { exports: {} };
  const dir = options.dirname ?? path.dirname(entry);
  new Function('exports', 'require', 'module', '__filename', '__dirname', code)(
    mod.exports,
    customRequire,
    mod,
    path.join(dir, 'main.cjs'),
    dir,
  );
  return mod.exports as CliPathSystemExports;
}

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-cli-path-'));
  return Promise.resolve(fn(dir)).finally(() => {
    // Restore permissions on any unreadable test files before recursive cleanup.
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const full = path.join(entry.parentPath, entry.name);
      try {
        if (!entry.isSymbolicLink()) fs.chmodSync(full, entry.isDirectory() ? 0o755 : 0o644);
      } catch {
        // Ignore entries already gone.
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

describe('cliPathSystem real filesystem & packaging', () => {
  it('treats a directory, unreadable file, or broken symlink at ~/.local/bin/authdeck as taken', async () => {
    const { cliSystem } = loadCliPathSystem();
    await withTempDir(async (dir) => {
      const scriptFile = path.join(dir, 'app.asar.out', CLI_SCRIPT);
      fs.mkdirSync(path.dirname(scriptFile), { recursive: true });
      fs.writeFileSync(scriptFile, 'module.exports = {};');

      const home = path.join(dir, 'home');
      const binDir = path.join(home, '.local', 'bin');
      const launcher = path.join(binDir, 'authdeck');
      fs.mkdirSync(binDir, { recursive: true });

      const linux: CliLayout = {
        platform: 'linux',
        name: 'authdeck',
        scriptFile,
        cliDir: path.join(dir, 'resources', 'cli'),
        home,
        executable: '/opt/AuthDeck Agent/authdeck-agent',
        appImage: false,
        dataDir: path.join(dir, 'data'),
        envPath: `${binDir}:/usr/bin`,
      };

      // Missing -> absent
      assert.equal(cliSystem.files.readText(launcher), null);
      assert.deepEqual(await cliPathState(linux, cliSystem), { state: 'absent', location: launcher });

      // Directory -> EISDIR handled as null -> taken
      fs.mkdirSync(launcher);
      assert.equal(cliSystem.files.readText(launcher), null);
      assert.deepEqual(await cliPathState(linux, cliSystem), { state: 'taken', location: launcher });
      fs.rmdirSync(launcher);

      // Broken symlink -> ENOENT on read, lstat sees link -> taken
      fs.symlinkSync(path.join(dir, 'does-not-exist'), launcher);
      assert.equal(cliSystem.files.readText(launcher), null);
      assert.deepEqual(await cliPathState(linux, cliSystem), { state: 'taken', location: launcher });
      fs.unlinkSync(launcher);

      // Unreadable regular file -> EACCES handled as null -> taken (skip only if running as root)
      if (process.getuid?.() !== 0) {
        fs.writeFileSync(launcher, 'secret');
        fs.chmodSync(launcher, 0o000);
        assert.equal(cliSystem.files.readText(launcher), null);
        assert.deepEqual(await cliPathState(linux, cliSystem), { state: 'taken', location: launcher });
        fs.chmodSync(launcher, 0o644);
        fs.unlinkSync(launcher);
      }

      // Our launcher -> installed
      cliSystem.files.writeExecutable(launcher, linuxLauncher(linux));
      assert.deepEqual(await cliPathState(linux, cliSystem), { state: 'installed', location: launcher, onPath: true });
    });
  });

  it('guards against $null in WRITE_USER_PATH when removing the last Windows user PATH entry', () => {
    const { WRITE_USER_PATH } = loadCliPathSystem();
    assert.match(WRITE_USER_PATH, /\$null\s+-eq\s+\$env:AUTHDECK_USER_PATH/);
    assert.match(WRITE_USER_PATH, /\{\s*''\s*\}/);
    assert.match(WRITE_USER_PATH, /-Name Path -Value \$value -Type ExpandString/);
    assert.doesNotMatch(WRITE_USER_PATH, /-Value \$env:AUTHDECK_USER_PATH/);
  });

  it('resolves scriptFile beside out/main.cjs (inside app.asar), separate from resources/cli', () => {
    const fakeAsarOut = '/Applications/AuthDeck Agent.app/Contents/Resources/app.asar/out';
    const { cliLayout } = loadCliPathSystem({ isPackaged: true, dirname: fakeAsarOut });
    const previousResourcesPath = process.resourcesPath;
    Object.defineProperty(process, 'resourcesPath', {
      value: '/Applications/AuthDeck Agent.app/Contents/Resources',
      configurable: true,
    });
    try {
      const mac = cliLayout('macos');
      assert.ok(mac);
      assert.equal(mac.scriptFile, path.join(fakeAsarOut, CLI_SCRIPT));
      assert.equal(mac.cliDir, path.join('/Applications/AuthDeck Agent.app/Contents/Resources', 'cli'));
      assert.notEqual(path.dirname(mac.scriptFile), mac.cliDir);
    } finally {
      Object.defineProperty(process, 'resourcesPath', { value: previousResourcesPath, configurable: true });
    }
  });

  it('keeps authdeck.cjs inside app.asar and ships only thin wrappers in extraResources', () => {
    const pkgPath = path.resolve(import.meta.dirname, '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      build: { files: string[]; extraResources: Array<{ from: string; to: string; filter?: string[] }> };
    };
    assert.ok(pkg.build.files.includes('out/**/*'));
    assert.ok(pkg.build.files.includes('!out/cli/**'));
    const cliResource = pkg.build.extraResources.find((entry) => entry.to === 'cli');
    assert.ok(cliResource);
    assert.deepEqual(cliResource.filter, ['authdeck', 'authdeck.cmd']);
  });
});

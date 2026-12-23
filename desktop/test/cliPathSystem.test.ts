import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildSync } from 'esbuild';
import { CLI_SCRIPT, addPathEntry, cliPathState, linuxLauncher, removePathEntry, type CliLayout, type CliSystem, type UserPathStore } from '../src/main/cliPath.ts';

interface CliPathSystemExports {
  writePathScript(key: string): string;
  registryPath(key: string, afterWrite: string | null): UserPathStore;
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
      const launcher = path.posix.join(home, '.local', 'bin', 'authdeck');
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
      // (Skipped on Windows: file symlinks need extra rights there, and there are no file modes.)
      if (process.platform !== 'win32') {
        fs.symlinkSync(path.join(dir, 'does-not-exist'), launcher);
        assert.equal(cliSystem.files.readText(launcher), null);
        assert.deepEqual(await cliPathState(linux, cliSystem), { state: 'taken', location: launcher });
        fs.unlinkSync(launcher);
      }

      // Unreadable regular file -> EACCES handled as null -> taken (skip only if running as root)
      if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        fs.writeFileSync(launcher, 'secret');
        fs.chmodSync(launcher, 0o000);
        assert.equal(cliSystem.files.readText(launcher), null);
        assert.deepEqual(await cliPathState(linux, cliSystem), { state: 'taken', location: launcher });
        fs.chmodSync(launcher, 0o644);
        fs.unlinkSync(launcher);
      }

      // Our launcher -> installed (on Windows the colon in C: splits this Linux PATH)
      cliSystem.files.writeExecutable(launcher, linuxLauncher(linux));
      assert.deepEqual(await cliPathState(linux, cliSystem), { state: 'installed', location: launcher, onPath: process.platform !== 'win32' });
    });
  });

  it('guards against $null in the write script when removing the last Windows user PATH entry', () => {
    const script = loadCliPathSystem().writePathScript('HKCU:\\Software\\ad-test');
    assert.match(script, /\$null\s+-eq\s+\$env:AUTHDECK_USER_PATH/);
    assert.match(script, /\{\s*''\s*\}/);
    assert.match(script, /-Name Path -Value \$value -Type \$kind/);
    assert.doesNotMatch(script, /-Value \$env:AUTHDECK_USER_PATH/);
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

  it('adds libasound2 and libgbm1 to the default deb dependencies', () => {
    const require = createRequire(import.meta.url);
    const pkg = require('../package.json') as { build: { deb: { depends: string[] } } };
    const { default: FpmTarget } = require('app-builder-lib/out/targets/FpmTarget.js') as { default: { prototype: { getDefaultDepends(target: string): string[] } } };
    // It's libasound2t64 on Ubuntu 24.04 and libasound2 on Debian 12 and Ubuntu 22.04. A fresh 22.04
    // doesn't have libgbm1 either.
    assert.deepEqual(pkg.build.deb.depends, [...FpmTarget.prototype.getDefaultDepends('deb'), 'libasound2t64 | libasound2', 'libgbm1']);
  });
});

describe('the user PATH in the Windows registry', { skip: process.platform !== 'win32' }, () => {
  const AGENT = 'C:\\Users\\Jörg Müller\\AppData\\Local\\Programs\\AuthDeck Agent\\resources\\cli';
  const ENTRIES = '%USERPROFILE%\\bin;C:\\Users\\Jörg Müller\\bin;C:\\Users\\Łukasz\\go\\bin;C:\\工具;C:\\R&D "x"\\😀';

  const powershell = (script: string): string =>
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`], { encoding: 'utf8', windowsHide: true }).trim();
  /** A string as a PowerShell expression that survives any console encoding. */
  const text = (value: string) => `[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${Buffer.from(value, 'utf16le').toString('base64')}'))`;

  /** Each test gets its own key under HKCU\Software and removes it. The real PATH is never touched. */
  function withKey(fn: (key: string, store: UserPathStore) => Promise<void>): Promise<void> {
    const key = `HKCU:\\Software\\ad-test-${crypto.randomBytes(6).toString('hex')}`;
    powershell(`$null = New-Item -Path '${key}'`);
    return fn(key, loadCliPathSystem().registryPath(key, null)).finally(() => powershell(`Remove-Item -LiteralPath '${key}' -Recurse`));
  }
  const set = (key: string, value: string, kind: string) => powershell(`$null = New-ItemProperty -LiteralPath '${key}' -Name Path -PropertyType ${kind} -Value (${text(value)})`);
  const stored = (key: string): { kind: string; value: string } => {
    const [kind, value] = powershell(
      `$k = Get-Item -LiteralPath '${key}'; $k.GetValueKind('Path'); [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')))`,
    ).split(/\r?\n/);
    return { kind: kind!, value: Buffer.from(value ?? '', 'base64').toString('utf16le') };
  };

  it('adds and removes the command without damaging other entries', () =>
    withKey(async (key, store) => {
      set(key, ENTRIES, 'ExpandString');
      assert.equal(await store.read(), ENTRIES);
      await store.write(addPathEntry(await store.read(), AGENT));
      assert.deepEqual(stored(key), { kind: 'ExpandString', value: `${ENTRIES};${AGENT}` });
      await store.write(removePathEntry(await store.read(), AGENT));
      assert.deepEqual(stored(key), { kind: 'ExpandString', value: ENTRIES });
    }));

  it('keeps REG_SZ as it is and creates a missing value as REG_EXPAND_SZ', async () => {
    await withKey(async (key, store) => {
      set(key, 'C:\\bin', 'String');
      await store.write(addPathEntry(await store.read(), AGENT));
      assert.deepEqual(stored(key), { kind: 'String', value: `C:\\bin;${AGENT}` });
    });
    await withKey(async (key, store) => {
      assert.equal(await store.read(), '');
      await store.write(AGENT);
      assert.deepEqual(stored(key), { kind: 'ExpandString', value: AGENT });
      await store.write(removePathEntry(await store.read(), AGENT));
      assert.deepEqual(stored(key), { kind: 'ExpandString', value: '' });
    });
  });

  it('refuses to write when an entry is damaged or the value is not a string', async () => {
    await withKey(async (key, store) => {
      set(key, 'C:\\J\uFFFDrg\\bin', 'ExpandString');
      await assert.rejects(async () => store.write(addPathEntry(await store.read(), AGENT)), /can't read, so it changed nothing/);
      assert.deepEqual(stored(key), { kind: 'ExpandString', value: 'C:\\J\uFFFDrg\\bin' });
    });
    await withKey(async (key, store) => {
      powershell(`$null = New-ItemProperty -LiteralPath '${key}' -Name Path -PropertyType MultiString -Value 'C:\\a','C:\\b'`);
      await assert.rejects(async () => store.write(addPathEntry(await store.read(), AGENT)), /is not text/);
      assert.equal(powershell(`(Get-Item -LiteralPath '${key}').GetValue('Path') -join '|'`), 'C:\\a|C:\\b');
    });
  });

  it('throws instead of returning an empty PATH when the key cannot be opened', async () => {
    const { registryPath } = loadCliPathSystem();
    await assert.rejects(registryPath(`HKCU:\\Software\\ad-test-${crypto.randomBytes(6).toString('hex')}`, null).read(), /Could not change your PATH/);
  });
});

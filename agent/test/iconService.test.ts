import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { InstalledApp } from '../src/apps/types';
import { IconService } from '../src/icons/service';
import { cleanIcon } from '../src/icons/png';
import { grayPng, pngChunk } from './helpers/png';

function macApp(id: string, bundlePath: string): Extract<InstalledApp, { platform: 'macos' }> {
  return {
    platform: 'macos',
    entry: { id, name: id, hasIcon: true },
    bundlePath,
    bundleId: id,
  };
}

function winApp(id: string, aumid: string): Extract<InstalledApp, { platform: 'windows'; kind: 'aumid' }> {
  return {
    platform: 'windows',
    kind: 'aumid',
    entry: { id, name: id, hasIcon: true },
    aumid,
  };
}

function cacheBaseFor(cacheDir: string, id: string, mtime = 0): string {
  const hash = crypto.createHash('sha1').update(id).digest('hex').slice(0, 20);
  return path.join(cacheDir, `${hash}-${mtime}`);
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('IconService concurrency and atomic caching', () => {
  it('coalesces concurrent uncached macOS renders into one run, renders via temp files, and writes atomically', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'authdeck-icons-'));
    try {
      const app = macApp('mac:/Applications/Test.app', path.join(cacheDir, 'missing.app'));
      const rawPng = grayPng(64, 64, { before: [pngChunk('tEXt', Buffer.from('drop-me'))] });
      const expectedB64 = cleanIcon(rawPng)!.toString('base64');
      const finalPng = `${cacheBaseFor(cacheDir, app.entry.id)}.png`;

      const gate = deferred();
      let calls = 0;
      const seenDests: string[] = [];
      const service = new IconService(cacheDir, null, {
        renderMac: async (jobs) => {
          calls += 1;
          for (const job of jobs) {
            seenDests.push(job.dest);
            assert.notEqual(job.dest, finalPng, 'macOS renderer must write to a temp path, not the live cache file');
            await fs.writeFile(job.dest, rawPng);
          }
          await gate.promise;
          return jobs.map(() => true);
        },
      });

      const pending = Array.from({ length: 6 }, () => service.icons(new Map([[app.entry.id, app]])));
      // Give all callers time to enter icons() and coalesce onto the single in-flight render.
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(calls, 1);
      // The live cache file must not exist yet while the uncleaned render is still in flight.
      assert.equal(await fs.stat(finalPng).catch(() => null), null);

      gate.resolve();
      const results = await Promise.all(pending);
      for (const res of results) {
        assert.deepEqual(res[app.entry.id], { mime: 'image/png', data: expectedB64 });
      }
      assert.equal(calls, 1);
      assert.equal(seenDests.length, 1);
      // Only the final cleaned .png remains on disk; no temp files left behind.
      const files = await fs.readdir(cacheDir);
      assert.deepEqual(files, [path.basename(finalPng)]);
      assert.deepEqual(await fs.readFile(finalPng), cleanIcon(rawPng));

      // A follow-up request serves straight from disk cache without rendering again.
      const cached = await service.icons(new Map([[app.entry.id, app]]));
      assert.deepEqual(cached[app.entry.id], { mime: 'image/png', data: expectedB64 });
      assert.equal(calls, 1);
    } finally {
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('coalesces overlapping concurrent batches so shared apps render once', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'authdeck-icons-overlap-'));
    try {
      const a = macApp('mac:a', path.join(cacheDir, 'a.app'));
      const b = macApp('mac:b', path.join(cacheDir, 'b.app'));
      const c = macApp('mac:c', path.join(cacheDir, 'c.app'));
      const pngA = grayPng(32, 32);
      const pngB = grayPng(48, 48);
      const pngC = grayPng(64, 64);
      const bySrc = new Map([
        [a.bundlePath, pngA],
        [b.bundlePath, pngB],
        [c.bundlePath, pngC],
      ]);

      const firstBatchStarted = deferred();
      const releaseFirst = deferred();
      const renderedSrcs: string[] = [];
      let batchCount = 0;

      const service = new IconService(cacheDir, null, {
        renderMac: async (jobs) => {
          const batch = ++batchCount;
          for (const job of jobs) {
            renderedSrcs.push(job.src);
            await fs.writeFile(job.dest, bySrc.get(job.src)!);
          }
          if (batch === 1) {
            firstBatchStarted.resolve();
            await releaseFirst.promise;
          }
          return jobs.map(() => true);
        },
      });

      const first = service.icons(new Map([['a', a], ['b', b]]));
      await firstBatchStarted.promise;
      const second = service.icons(new Map([['b', b], ['c', c]]));
      releaseFirst.resolve();

      const [r1, r2] = await Promise.all([first, second]);
      assert.equal(r1.a?.data, cleanIcon(pngA)!.toString('base64'));
      assert.equal(r1.b?.data, cleanIcon(pngB)!.toString('base64'));
      assert.equal(r2.b?.data, cleanIcon(pngB)!.toString('base64'));
      assert.equal(r2.c?.data, cleanIcon(pngC)!.toString('base64'));
      assert.deepEqual(renderedSrcs.sort(), [a.bundlePath, b.bundlePath, c.bundlePath].sort());
    } finally {
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('removes stale corrupt cached PNGs and writes .none atomically when no servable icon exists', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'authdeck-icons-none-'));
    try {
      const app = macApp('mac:none', path.join(cacheDir, 'none.app'));
      const base = cacheBaseFor(cacheDir, app.entry.id);
      await fs.writeFile(`${base}.png`, Buffer.from('not-a-png'));

      let calls = 0;
      const service = new IconService(cacheDir, null, {
        renderMac: async (jobs) => {
          calls += 1;
          return jobs.map(() => false);
        },
      });

      const [r1, r2] = await Promise.all([
        service.icons(new Map([[app.entry.id, app]])),
        service.icons(new Map([[app.entry.id, app]])),
      ]);
      assert.equal(r1[app.entry.id], null);
      assert.equal(r2[app.entry.id], null);
      assert.equal(calls, 1);
      assert.deepEqual(await fs.readdir(cacheDir), [`${path.basename(base)}.none`]);

      // Subsequent call reads the .none marker and skips rendering.
      assert.equal((await service.icons(new Map([[app.entry.id, app]])))[app.entry.id], null);
      assert.equal(calls, 1);
    } finally {
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('clears in-flight tracking and temp files after a render failure so a retry succeeds', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'authdeck-icons-retry-'));
    try {
      const app = macApp('mac:retry', path.join(cacheDir, 'retry.app'));
      const png = grayPng(32, 32);
      let attempt = 0;
      const service = new IconService(cacheDir, null, {
        renderMac: async (jobs) => {
          attempt += 1;
          if (attempt === 1) {
            await fs.writeFile(jobs[0]!.dest, Buffer.from('partial'));
            throw new Error('osascript failed');
          }
          await fs.writeFile(jobs[0]!.dest, png);
          return [true];
        },
      });

      await assert.rejects(
        Promise.all([service.icons(new Map([[app.entry.id, app]])), service.icons(new Map([[app.entry.id, app]]))]),
        /osascript failed/,
      );
      assert.deepEqual(await fs.readdir(cacheDir), [], 'partial temp file is cleaned up on failure');

      const retried = await service.icons(new Map([[app.entry.id, app]]));
      assert.equal(retried[app.entry.id]?.data, cleanIcon(png)!.toString('base64'));
      assert.equal(attempt, 2);
    } finally {
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('coalesces concurrent Windows icon renders and caches atomically', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'authdeck-icons-win-'));
    try {
      const app = winApp('win:calc', 'Microsoft.WindowsCalculator!App');
      const png = grayPng(64, 64);
      const gate = deferred();
      let calls = 0;
      const service = new IconService(cacheDir, null, {
        renderWindows: async (jobs) => {
          calls += 1;
          await gate.promise;
          return jobs.map(() => png.toString('base64'));
        },
      });

      const pending = Array.from({ length: 4 }, () => service.icons(new Map([[app.entry.id, app]])));
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(calls, 1);
      gate.resolve();
      const results = await Promise.all(pending);
      for (const res of results) assert.equal(res[app.entry.id]?.data, cleanIcon(png)!.toString('base64'));
      assert.equal(calls, 1);
    } finally {
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('serves real concurrent macOS icon requests without ENOENT or truncated reads', { skip: process.platform !== 'darwin' }, async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'authdeck-icons-real-'));
    try {
      const calc = macApp('mac:/System/Applications/Calculator.app', '/System/Applications/Calculator.app');
      const service = new IconService(cacheDir, null);
      const results = await Promise.all(Array.from({ length: 5 }, () => service.icons(new Map([[calc.entry.id, calc]]))));
      const first = results[0]![calc.entry.id];
      assert.ok(first && first.mime === 'image/png' && first.data.length > 0);
      for (const res of results) assert.deepEqual(res[calc.entry.id], first);
    } finally {
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });
});

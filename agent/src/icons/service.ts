import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { InstalledApp } from '../apps/types';
import { renameOverAsync } from '../files';
import type { AppIcon } from '../protocol';
import type { LinuxIconResolver } from './linux';
import { renderMacIcons } from './mac';
import { cleanIcon, MAX_ICON_PIXELS } from './png';
import { runProcess } from '../proc';
import { aumidShellPath, renderWindowsIcons } from './windows';

const NO_ICON_SUFFIX = '.none';

export interface IconRenderers {
  renderMac?: typeof renderMacIcons;
  renderWindows?: typeof renderWindowsIcons;
}

interface RenderJob {
  app: InstalledApp;
  cacheBase: string;
  resolve: (icon: AppIcon | null) => void;
  reject: (err: unknown) => void;
}

/** Serves app icons, caching rendered PNGs on disk keyed by app id and the app file's mtime. */
export class IconService {
  /** In-flight renders keyed by cacheBase, so concurrent callers share one render and never race on cache files. */
  private readonly inFlight = new Map<string, Promise<AppIcon | null>>();

  constructor(
    private readonly cacheDir: string,
    private readonly linuxResolver: LinuxIconResolver | null,
    private readonly renderers: IconRenderers = {},
  ) {}

  async icons(apps: Map<string, InstalledApp | undefined>): Promise<Record<string, AppIcon | null>> {
    const result: Record<string, AppIcon | null> = {};
    const candidates: { id: string; app: InstalledApp; cacheBase: string }[] = [];
    const waiting: { id: string; promise: Promise<AppIcon | null> }[] = [];
    for (const [id, app] of apps) {
      result[id] = null;
      if (!app || !app.entry.hasIcon) continue;
      if (app.platform === 'linux') {
        result[id] = app.desktop.icon ? await this.linuxResolver!.load(app.desktop.icon) : null;
        continue;
      }
      const cacheBase = await this.cacheBase(app);
      const pending = this.inFlight.get(cacheBase);
      if (pending) {
        waiting.push({ id, promise: pending });
        continue;
      }
      const cached = await readCached(cacheBase);
      if (cached === undefined) candidates.push({ id, app, cacheBase });
      else result[id] = cached;
    }
    // Register every uncached job synchronously so concurrent calls coalesce with this batch.
    const toRender: RenderJob[] = [];
    for (const candidate of candidates) {
      const existing = this.inFlight.get(candidate.cacheBase);
      if (existing) {
        waiting.push({ id: candidate.id, promise: existing });
        continue;
      }
      let resolve!: (icon: AppIcon | null) => void;
      let reject!: (err: unknown) => void;
      const promise = new Promise<AppIcon | null>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      this.inFlight.set(candidate.cacheBase, promise);
      toRender.push({ app: candidate.app, cacheBase: candidate.cacheBase, resolve, reject });
      waiting.push({ id: candidate.id, promise });
    }
    if (toRender.length > 0) void this.runBatch(toRender);
    if (waiting.length > 0) {
      const resolved = await Promise.all(waiting.map((item) => item.promise));
      for (const [index, item] of waiting.entries()) result[item.id] = resolved[index]!;
    }
    return result;
  }

  private async runBatch(jobs: RenderJob[]): Promise<void> {
    try {
      await fs.mkdir(this.cacheDir, { recursive: true });
      const rendered = await this.render(jobs);
      await Promise.all(
        jobs.map(async (job, index) => {
          try {
            const png = await servable(rendered[index] ?? null, job.app.platform, job.cacheBase);
            const icon: AppIcon | null = png ? { mime: 'image/png', data: png.toString('base64') } : null;
            if (png) {
              await writeFileAtomically(`${job.cacheBase}.png`, png);
            } else {
              await fs.rm(`${job.cacheBase}.png`, { force: true });
              await writeFileAtomically(job.cacheBase + NO_ICON_SUFFIX, '');
            }
            this.inFlight.delete(job.cacheBase);
            job.resolve(icon);
          } catch (err) {
            this.inFlight.delete(job.cacheBase);
            job.reject(err);
          }
        }),
      );
    } catch (err) {
      for (const job of jobs) {
        this.inFlight.delete(job.cacheBase);
        job.reject(err);
      }
    }
  }

  private async cacheBase(app: InstalledApp): Promise<string> {
    const source = iconSourceFile(app);
    const mtime = source ? Math.trunc((await fs.stat(source).catch(() => null))?.mtimeMs ?? 0) : 0;
    const hash = crypto.createHash('sha1').update(app.entry.id).digest('hex').slice(0, 20);
    return path.join(this.cacheDir, `${hash}-${mtime}`);
  }

  /** All jobs come from one platform's catalog. */
  private async render(jobs: { app: InstalledApp; cacheBase: string }[]): Promise<(Buffer | null)[]> {
    if (jobs[0]!.app.platform === 'macos') {
      const temps = jobs.map((job) => tempFilePath(job.cacheBase, 'render.png'));
      const renderMac = this.renderers.renderMac ?? renderMacIcons;
      try {
        const ok = await renderMac(jobs.map((job, i) => ({ src: renderSource(job.app), dest: temps[i]! })));
        // The script wrote the temp files itself; read them back before cleaning them up.
        return await Promise.all(jobs.map((_, i) => (ok[i] ? fs.readFile(temps[i]!).catch(() => null) : null)));
      } finally {
        await Promise.all(temps.map((file) => fs.rm(file, { force: true })));
      }
    }
    const renderWindows = this.renderers.renderWindows ?? renderWindowsIcons;
    const pngs = await renderWindows(jobs.map((job) => ({ path: renderSource(job.app) })));
    return pngs.map((png) => (png ? Buffer.from(png, 'base64') : null));
  }
}

/** What the OS icon renderer is pointed at. */
function renderSource(app: InstalledApp): string {
  switch (app.platform) {
    case 'macos':
      return app.bundlePath;
    case 'windows':
      return app.kind === 'aumid' ? aumidShellPath(app.aumid) : app.lnkPath;
    case 'linux':
      return app.desktop.filePath;
  }
}

/** File whose change should invalidate the cached icon. */
function iconSourceFile(app: InstalledApp): string | null {
  switch (app.platform) {
    case 'macos':
      return path.join(app.bundlePath, 'Contents', 'Info.plist');
    case 'windows':
      return app.kind === 'lnk' ? app.lnkPath : null;
    case 'linux':
      return app.desktop.filePath;
  }
}

function tempFilePath(target: string, tag: string): string {
  return path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${crypto.randomUUID()}.${tag}`);
}

/** Writes beside the target and renames, so concurrent readers never observe partial files. */
async function writeFileAtomically(file: string, content: Buffer | string): Promise<void> {
  const temp = tempFilePath(file, 'tmp');
  try {
    await fs.writeFile(temp, content);
    await renameOverAsync(temp, file);
  } catch (err) {
    await fs.rm(temp, { force: true });
    throw err;
  }
}

/**
 * The rendered icon, cleaned (png.ts cleanIcon), if the app will take it (a PNG up to 256×256 and
 * 256 KB). macOS and Windows render at 128, so this is a guard: a bigger PNG on macOS is scaled
 * down with sips in a private temp file, and anything still unfit is sent as no icon.
 */
async function servable(png: Buffer | null, platform: InstalledApp['platform'], cacheBase: string): Promise<Buffer | null> {
  if (!png) return null;
  const cleaned = cleanIcon(png);
  if (cleaned || platform !== 'macos') return cleaned;
  const temp = tempFilePath(cacheBase, 'scale.png');
  try {
    await fs.writeFile(temp, png);
    const scaled = await runProcess('sips', ['-s', 'format', 'png', '-Z', String(MAX_ICON_PIXELS), temp], { timeoutMs: 10_000 }).catch(() => null);
    const again = scaled?.exitCode === 0 ? await fs.readFile(temp).catch(() => null) : null;
    return again && cleanIcon(again);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

/** Cached icon, null when a previous render found none, undefined when not cached. */
async function readCached(cacheBase: string): Promise<AppIcon | null | undefined> {
  const png = await fs.readFile(`${cacheBase}.png`).catch(() => null);
  // A cache from before icons were checked or cleaned may hold anything: clean it, or render it again.
  const icon = png && cleanIcon(png);
  if (icon) return { mime: 'image/png', data: icon.toString('base64') };
  if (png) return undefined;
  const none = await fs.stat(cacheBase + NO_ICON_SUFFIX).catch(() => null);
  return none ? null : undefined;
}

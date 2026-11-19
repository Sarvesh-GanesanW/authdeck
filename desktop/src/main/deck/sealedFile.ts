import fs from 'node:fs/promises';
import path from 'node:path';
import { ensurePrivateDir, writeFileAtomic } from './atomicFile.ts';

/** Seals text with the computer's key store (Electron safeStorage in the app, a fake in tests). */
export interface Sealer {
  seal(text: string): Promise<Uint8Array>;
  open(sealed: Uint8Array): Promise<string>;
}

/**
 * One JSON document kept sealed in one file, read once and then held in memory. Changes run one
 * at a time and each is written atomically before it resolves, so two calls never lose a write.
 */
export class SealedJsonFile<T> {
  private cached: T | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  private readonly file: string;
  private readonly sealer: Sealer;
  private readonly empty: () => T;
  /** Checks a document read back from disk; throws when it isn't one this version writes. */
  private readonly parse: (value: unknown) => T;

  constructor(file: string, sealer: Sealer, empty: () => T, parse: (value: unknown) => T) {
    this.file = file;
    this.sealer = sealer;
    this.empty = empty;
    this.parse = parse;
  }

  read(): Promise<T> {
    return this.serialized(() => this.load());
  }

  /** Applies `change` to the latest document and writes it; resolves with what `change` returned. */
  update<R>(change: (document: T) => R): Promise<R> {
    return this.serialized(async () => {
      const document = structuredClone(await this.load());
      const result = change(document);
      await ensurePrivateDir(path.dirname(this.file));
      await writeFileAtomic(this.file, await this.sealer.seal(JSON.stringify(document)));
      this.cached = document;
      return result;
    });
  }

  private serialized<R>(job: () => Promise<R>): Promise<R> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<T> {
    if (this.cached) return this.cached;
    let sealed: Buffer;
    try {
      sealed = await fs.readFile(this.file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      this.cached = this.empty();
      return this.cached;
    }
    this.cached = this.parse(JSON.parse(await this.sealer.open(sealed)));
    return this.cached;
  }
}

import fs from 'node:fs/promises';
import path from 'node:path';
import { ensurePrivateDir, writeFileAtomic } from './atomicFile.ts';
import { DeckError, KeyStoreUnavailableError, storageDamaged, storageRetired } from './errors.ts';

/**
 * Seals text with the computer's key store (Electron safeStorage in the app, a fake in tests).
 * Throws KeyStoreUnavailableError when the store can't be used right now, so that isn't taken
 * for a damaged file.
 */
export interface Sealer {
  seal(text: string): Promise<Uint8Array>;
  open(sealed: Uint8Array): Promise<string>;
}

/**
 * One JSON document kept sealed in one file, read once and then held in memory. Changes run one
 * at a time and each is written atomically before it resolves, so two calls never lose a write.
 * A file that exists but can't be opened, parsed or recognised rejects with 'storage-damaged'.
 * Once retired (a reset is about to delete the file), every call is refused and a queued change
 * is dropped instead of writing the old document back.
 */
export class SealedJsonFile<T> {
  private cached: T | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private retired = false;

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
      const sealed = await this.sealer.seal(JSON.stringify(document));
      // Checked again after the seal, which takes a while: a reset may have retired this meanwhile.
      this.refuseIfRetired();
      await ensurePrivateDir(path.dirname(this.file));
      await writeFileAtomic(this.file, sealed);
      this.cached = document;
      return result;
    });
  }

  /**
   * Refuses every later call and drops the queued ones, then resolves once the change already
   * writing (if any) is done, so deleting the file afterwards leaves nothing to write it back.
   */
  async retire(): Promise<void> {
    this.retired = true;
    this.cached = null;
    await this.queue;
  }

  private serialized<R>(job: () => Promise<R>): Promise<R> {
    const guarded = () => {
      this.refuseIfRetired();
      return job();
    };
    const run = this.queue.then(guarded, guarded);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private refuseIfRetired(): void {
    if (this.retired) throw storageRetired();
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
    this.cached = await this.opened(sealed);
    return this.cached;
  }

  /** The document in `sealed`; a key store that can't be used now is passing, anything else is damage. */
  private async opened(sealed: Uint8Array): Promise<T> {
    try {
      return this.parse(JSON.parse(await this.sealer.open(sealed)));
    } catch (err) {
      if (err instanceof KeyStoreUnavailableError || err instanceof DeckError) throw err;
      throw storageDamaged(`The deck's sealed file ${path.basename(this.file)}`, err);
    }
  }
}

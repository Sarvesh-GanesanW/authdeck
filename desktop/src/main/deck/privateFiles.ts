import fs from 'node:fs/promises';
import path from 'node:path';
import { deckFilePathProblem, MAX_DECK_WRITE_BYTES } from '../../shared/deckBridge.ts';
import { appendFileSynced, ensurePrivateDir, readTextIfExists, writeFileAtomic } from './atomicFile.ts';
import { DeckError, storageFailed } from './errors.ts';

/**
 * The deck's private folder (what Paths.document is on a phone). Every path is checked against
 * the bridge's rule and then resolved under the root, so nothing outside it is reachable even if
 * the rule ever let something through. Folders are 0700 and files 0600; writes are atomic, and
 * appends are fsynced before they resolve.
 */
export class DeckPrivateFiles {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async readText(relative: unknown): Promise<string | null> {
    const file = this.resolve(relative);
    try {
      return await readTextIfExists(file);
    } catch (err) {
      throw storageFailed('read a deck file', err);
    }
  }

  async writeText(relative: unknown, text: unknown, options: unknown): Promise<void> {
    const file = this.resolve(relative);
    if (typeof text !== 'string') throw new DeckError('bad-path', 'A file can only hold text.');
    if (Buffer.byteLength(text, 'utf8') > MAX_DECK_WRITE_BYTES) throw new DeckError('too-large', `One write can be at most ${MAX_DECK_WRITE_BYTES / (1024 * 1024)} MB.`);
    const append = typeof options === 'object' && options !== null && (options as { append?: unknown }).append === true;
    try {
      await this.ensureFolders(path.dirname(file));
      if (append) await appendFileSynced(file, text);
      else await writeFileAtomic(file, text);
    } catch (err) {
      throw storageFailed('save a deck file', err);
    }
  }

  async list(folder: unknown): Promise<string[]> {
    const dir = this.resolve(folder, { allowRoot: true });
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      // Temp files of an interrupted write start with a dot; the deck never names a file so.
      return entries.filter((entry) => entry.isFile() && !entry.name.startsWith('.')).map((entry) => entry.name);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw storageFailed('list deck files', err);
    }
  }

  async remove(relative: unknown): Promise<void> {
    const file = this.resolve(relative);
    try {
      await fs.rm(file, { force: true });
    } catch (err) {
      throw storageFailed('delete a deck file', err);
    }
  }

  async removeFolder(folder: unknown): Promise<void> {
    const dir = this.resolve(folder);
    try {
      await fs.rm(dir, { recursive: true, force: true });
    } catch (err) {
      throw storageFailed('delete a deck folder', err);
    }
  }

  private resolve(relative: unknown, options: { allowRoot?: boolean } = {}): string {
    const problem = deckFilePathProblem(relative, options);
    if (problem !== null) throw new DeckError('bad-path', problem);
    const resolved = path.resolve(this.root, ...(relative as string).split('/').filter(Boolean));
    const inside = resolved === this.root || resolved.startsWith(this.root + path.sep);
    if (!inside) throw new DeckError('bad-path', 'The path leads outside the deck folder.');
    return resolved;
  }

  /** Each folder from the root down, so every one of them is private, not only the last. */
  private async ensureFolders(dir: string): Promise<void> {
    await ensurePrivateDir(this.root);
    const parts = path.relative(this.root, dir).split(path.sep).filter(Boolean);
    let current = this.root;
    for (const part of parts) {
      current = path.join(current, part);
      await ensurePrivateDir(current);
    }
  }
}

import { deckClipboardSecretProblem } from '../../shared/deckBridge.ts';
import { DeckError } from './errors.ts';

/** The system clipboard's text (asynchronous in Electron 45), or a stand-in in tests. */
export interface TextClipboard {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
  clear(): void;
}

export interface ClipboardSecretDeps {
  clipboard: TextClipboard;
  setTimer?: (run: () => void, ms: number) => () => void;
}

function defaultTimer(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

/**
 * Copies a 2FA code for the deck and takes it off the clipboard again later, but only while the
 * clipboard still holds exactly that code: whatever the person copied meanwhile stays. One code
 * is pending at a time; a new one replaces the earlier clear.
 */
export class ClipboardSecrets {
  private readonly clipboard: TextClipboard;
  private readonly setTimer: (run: () => void, ms: number) => () => void;
  private pending: { text: string; cancel: () => void } | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: ClipboardSecretDeps) {
    this.clipboard = deps.clipboard;
    this.setTimer = deps.setTimer ?? defaultTimer;
  }

  async writeSecret(text: unknown, clearAfterMs: unknown): Promise<void> {
    const problem = deckClipboardSecretProblem(text, clearAfterMs);
    if (problem !== null) throw new DeckError('bad-value', problem);
    await this.serialized(async () => {
      // Write first: if writing fails, keep the previous pending clear intact so the earlier code
      // is still wiped on schedule.
      await this.clipboard.writeText(text as string);
      this.pending?.cancel();
      const entry: { text: string; cancel: () => void } = { text: text as string, cancel: () => undefined };
      entry.cancel = this.setTimer(() => {
        void this.clearEntry(entry).catch(() => undefined);
      }, clearAfterMs as number);
      this.pending = entry;
    });
  }

  /** The timer ran out, or the app is quitting: clears the code if it is still what the clipboard holds. */
  clearPending(): Promise<void> {
    return this.serialized(() => this.clearActive());
  }

  private clearEntry(entry: { text: string; cancel: () => void }): Promise<void> {
    return this.serialized(async () => {
      if (this.pending !== entry) return;
      await this.clearActive();
    });
  }

  private async clearActive(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    pending.cancel();
    this.pending = null;
    if ((await this.clipboard.readText()) === pending.text) this.clipboard.clear();
  }

  private serialized(job: () => Promise<void>): Promise<void> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/**
 * Progress for the desktop's transfers panel: per transfer, bytes done, total and rate, at most
 * about four times a second however fast chunks arrive.
 */
export const PROGRESS_INTERVAL_MS = 250;
/** The rate is measured over this much recent time. */
const RATE_WINDOW_MS = 3000;

export interface TransferProgress {
  transferId: string;
  bytesDone: number;
  bytesTotal: number;
  bytesPerSecond: number;
}

interface Track<L> {
  label: L;
  bytesDone: number;
  bytesTotal: number;
  lastSentAt: number;
  /** (time, bytesDone) samples within the rate window, oldest first. */
  samples: { at: number; bytes: number }[];
}

/** `L` is what the listener needs besides the numbers (which device, which file). */
export class ProgressReporter<L> {
  private readonly tracks = new Map<string, Track<L>>();

  constructor(
    private readonly send: (progress: TransferProgress, label: L) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** Sets where a transfer stands (on start, resume, or a chunk that failed and was rolled back). */
  set(transferId: string, bytesDone: number, bytesTotal: number, label: L): void {
    const track = this.tracks.get(transferId) ?? { label, bytesDone, bytesTotal, lastSentAt: -Infinity, samples: [] };
    track.bytesDone = bytesDone;
    track.bytesTotal = bytesTotal;
    this.tracks.set(transferId, track);
    this.report(transferId, track, false);
  }

  has(transferId: string): boolean {
    return this.tracks.has(transferId);
  }

  /** Bytes moved for a transfer `set` was called for. */
  add(transferId: string, bytes: number): void {
    const track = this.tracks.get(transferId);
    if (!track) return;
    track.bytesDone = Math.min(track.bytesTotal, track.bytesDone + bytes);
    this.report(transferId, track, false);
  }

  /** Sends the final numbers now and forgets the transfer. */
  finish(transferId: string): void {
    const track = this.tracks.get(transferId);
    if (!track) return;
    this.report(transferId, track, true);
    this.tracks.delete(transferId);
  }

  forget(transferId: string): void {
    this.tracks.delete(transferId);
  }

  private report(transferId: string, track: Track<L>, force: boolean): void {
    const now = this.now();
    if (!force && now - track.lastSentAt < PROGRESS_INTERVAL_MS) return;
    track.lastSentAt = now;
    // Sampled only when sent, so a fast transfer keeps about a dozen samples, not one per socket read.
    track.samples.push({ at: now, bytes: track.bytesDone });
    while (track.samples.length > 1 && now - track.samples[0]!.at > RATE_WINDOW_MS) track.samples.shift();
    const oldest = track.samples[0]!;
    const seconds = (now - oldest.at) / 1000;
    const bytesPerSecond = seconds > 0 ? Math.max(0, Math.round((track.bytesDone - oldest.bytes) / seconds)) : 0;
    this.send({ transferId, bytesDone: track.bytesDone, bytesTotal: track.bytesTotal, bytesPerSecond }, track.label);
  }
}

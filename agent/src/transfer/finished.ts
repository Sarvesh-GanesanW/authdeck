/**
 * Transfers that came to a good end, kept for a while. When the Wi-Fi drops at the very last
 * moment, the file is there but the phone never hears it, and it asks again. Without this the
 * agent would answer that it knows no such transfer: the phone would throw away a whole download,
 * or send a file a second time. In memory only.
 */
import type { TransferRecord } from './records';

/** A phone that went out of range asks when it is back. */
export const FINISHED_KEPT_MS = 24 * 60 * 60 * 1000;
/** Bounds the memory; the oldest go first. A record holds one hash per chunk. */
const MAX_KEPT = 1000;
const MAX_KEPT_CHUNKS = 100_000;

export interface FinishedTransfer {
  record: TransferRecord;
  /** What the phone was told, and is told again. */
  reply: { savedAs?: string; size: number };
  finishedAt: number;
}

export class FinishedTransfers {
  /** Oldest first. */
  private readonly kept = new Map<string, FinishedTransfer>();
  private chunks = 0;

  constructor(private readonly now: () => number) {}

  add(record: TransferRecord, reply: FinishedTransfer['reply']): void {
    this.kept.set(record.id, { record, reply, finishedAt: this.now() });
    this.chunks += record.chunkSha256.length;
    for (const id of this.kept.keys()) {
      if (this.kept.size <= MAX_KEPT && this.chunks <= MAX_KEPT_CHUNKS) break;
      this.forget(id);
    }
  }

  get(id: string): FinishedTransfer | undefined {
    return this.kept.get(id);
  }

  forgetDevice(deviceId: string): void {
    for (const [id, { record }] of this.kept) if (record.deviceId === deviceId) this.forget(id);
  }

  sweep(): void {
    for (const [id, { finishedAt }] of this.kept) if (this.now() - finishedAt >= FINISHED_KEPT_MS) this.forget(id);
  }

  private forget(id: string): void {
    this.chunks -= this.kept.get(id)?.record.chunkSha256.length ?? 0;
    this.kept.delete(id);
  }
}

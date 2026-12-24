/**
 * Transfers that came to a good end, kept for a while. When the Wi-Fi drops at the very last
 * moment, the file is there but the phone never hears it, and it asks again. Without this the
 * agent would answer that it knows no such transfer: the phone would throw away a whole download,
 * or send a file a second time. The records of the newest uploads stay on disk as long, so that a
 * restarted agent still knows them; whether a file is where it was put is looked up when the phone asks.
 */
import { placedName } from './names';
import type { TransferRecord, UploadRecord } from './records';

/** A phone that went out of range asks when it is back. */
export const FINISHED_KEPT_MS = 24 * 60 * 60 * 1000;
/** Bounds the memory; the oldest go first. A record holds one hash per chunk. */
const MAX_KEPT = 1000;
const MAX_KEPT_CHUNKS = 100_000;
/** Uploads whose record stays on disk. After a restart a phone asks only about files that were on their way just then. */
const MAX_ON_DISK = 100;

export interface FinishedTransfer {
  record: TransferRecord;
  /** What the phone was told, and is told again. */
  reply: { savedAs?: string; size: number };
  finishedAt: number;
}

export class FinishedTransfers {
  /** Oldest first. No reply yet: finished before the agent was restarted. */
  private readonly kept = new Map<string, Omit<FinishedTransfer, 'reply'> & { reply: FinishedTransfer['reply'] | null }>();
  /** Oldest first. */
  private readonly onDisk = new Set<string>();
  private chunks = 0;

  constructor(
    private readonly now: () => number,
    /** Called when the record of an upload needs to be on disk no longer. */
    private readonly dropped: (id: string) => void,
  ) {}

  add(record: TransferRecord, reply: FinishedTransfer['reply']): void {
    this.keep(record, reply, this.now());
  }

  addFromBefore(record: UploadRecord): void {
    this.keep(record, null, record.activeAt);
  }

  private keep(record: TransferRecord, reply: FinishedTransfer['reply'] | null, finishedAt: number): void {
    this.kept.set(record.id, { record, reply, finishedAt });
    if (record.direction === 'upload') this.onDisk.add(record.id);
    if (this.onDisk.size > MAX_ON_DISK) for (const oldest of [...this.onDisk].slice(0, -MAX_ON_DISK)) this.takeOffDisk(oldest);
    this.chunks += record.chunkSha256.length;
    for (const id of this.kept.keys()) {
      if (this.kept.size <= MAX_KEPT && this.chunks <= MAX_KEPT_CHUNKS) break;
      this.forget(id);
    }
  }

  get(id: string): FinishedTransfer | undefined {
    const kept = this.kept.get(id);
    return kept?.reply ? { ...kept, reply: kept.reply } : undefined;
  }

  /** The transfer `deviceId` asks about; one from before a restart counts only while its very file is where it was put. */
  async recall(id: string, deviceId: string): Promise<TransferRecord | undefined> {
    const kept = this.kept.get(id);
    if (!kept || kept.record.deviceId !== deviceId) return undefined;
    const { record } = kept;
    if (kept.reply || record.direction !== 'upload') return record;
    const { dev, ino } = record.partIdentity;
    const savedAs = await placedName(record.receiveDir, record.name, (file) => file.dev.toString() === dev && file.ino.toString() === ino && file.size === BigInt(record.size));
    if (this.kept.get(id) !== kept) return undefined;
    if (savedAs === null) {
      this.forget(id);
      return undefined;
    }
    kept.reply = { savedAs, size: record.size };
    return record;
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
    this.takeOffDisk(id);
  }

  private takeOffDisk(id: string): void {
    if (this.onDisk.delete(id)) this.dropped(id);
  }
}

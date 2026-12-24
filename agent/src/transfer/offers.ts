/**
 * Files put up for a device that it hasn't taken yet, one small file each beside the transfer
 * records, so that a restart of the agent in the middle of a thousand files loses none of them. The
 * file itself is looked at again when the device takes it: it must be the one that was offered.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isAbsolutePath, isCount, isIdentity, isSafeName, isText, MAX_FILE_SIZE, RECORDS_DIR, TRANSFER_ID, type FileIdentity } from './records';

const OFFER_SUFFIX = '.offer';

/** A file the computer put up for a device (file.offered), until the device pulls or declines it. */
export interface Offer {
  offerId: string;
  deviceId: string;
  /** The real path (links resolved). */
  sourcePath: string;
  sourceIdentity: FileIdentity;
  name: string;
  size: number;
  mtimeMs: number;
  createdAt: number;
  /** Counts up with every offer: the order they were put up in. */
  place: number;
}

function isOffer(value: unknown): value is Offer {
  const o = value as { [K in keyof Offer]?: unknown } | null;
  if (typeof o !== 'object' || o === null || typeof o.offerId !== 'string' || !TRANSFER_ID.test(o.offerId) || !isText(o.deviceId)) return false;
  if (!isAbsolutePath(o.sourcePath) || !isIdentity(o.sourceIdentity) || !isText(o.name) || !isSafeName(o.name)) return false;
  return isCount(o.size) && o.size <= MAX_FILE_SIZE && typeof o.mtimeMs === 'number' && isCount(o.createdAt) && isCount(o.place);
}

export class OfferStore {
  private readonly folder: string;
  private readonly saving = new Map<string, Promise<void>>();
  private readonly dropping = new Map<string, Promise<void>>();

  constructor(home: string) {
    this.folder = path.join(home, RECORDS_DIR);
  }

  /** The offers saved after `since`, in their order. Older ones, and files it can't use, are deleted. */
  load(since: number): Offer[] {
    const offers: Offer[] = [];
    for (const name of fs.readdirSync(this.folder)) {
      if (!name.endsWith(OFFER_SUFFIX)) continue;
      const file = path.join(this.folder, name);
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        // Damaged: dropped below.
      }
      if (isOffer(parsed) && `${parsed.offerId}${OFFER_SUFFIX}` === name && parsed.createdAt > since) offers.push(parsed);
      else fs.rmSync(file, { force: true });
    }
    return offers.sort((a, b) => a.place - b.place);
  }

  /** An offer that can't be saved still stands, until the agent ends. */
  async save(offer: Offer): Promise<void> {
    const saved = fsp.writeFile(this.fileOf(offer.offerId), JSON.stringify(offer), { mode: 0o600 }).catch(() => undefined);
    this.saving.set(offer.offerId, saved);
    await saved;
    this.saving.delete(offer.offerId);
  }

  /** Done once the offer can't come back after a restart; asked again, it waits for the same. */
  drop(offerId: string): Promise<void> {
    const earlier = this.dropping.get(offerId);
    if (earlier) return earlier;
    const dropped = (async () => {
      await this.saving.get(offerId);
      await fsp.rm(this.fileOf(offerId), { force: true }).catch(() => undefined);
      this.dropping.delete(offerId);
    })();
    this.dropping.set(offerId, dropped);
    return dropped;
  }

  /** Every offer that ended is off the disk. */
  async settled(): Promise<void> {
    await Promise.all(this.dropping.values());
  }

  private fileOf(offerId: string): string {
    return path.join(this.folder, `${offerId}${OFFER_SUFFIX}`);
  }
}

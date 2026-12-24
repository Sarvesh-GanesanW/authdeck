/**
 * Notifications for finished files. One file is told at once, by its name. Of files that arrive
 * together the first is told, and the others in one notification once no more come.
 */
import type { TransferNotice } from '../shared/transfers.ts';

/** Files that finish within this time of one another belong together. */
export const TOGETHER_MS = 5_000;

export class TransferNotices {
  /** For each device and direction: the files since the first one, and the timer that tells of them. */
  private readonly gathering = new Map<string, { more: number; timer: ReturnType<typeof setTimeout> }>();
  private readonly show: (notice: TransferNotice) => void;

  constructor(show: (notice: TransferNotice) => void) {
    this.show = show;
  }

  add(notice: TransferNotice): void {
    const key = `${notice.showRowId === null ? 'to' : 'from'} ${notice.deviceName}`;
    const before = this.gathering.get(key);
    clearTimeout(before?.timer);
    const more = before ? before.more + 1 : 0;
    const timer = setTimeout(() => {
      this.gathering.delete(key);
      if (more > 0) this.show(more === 1 ? notice : together(notice, more));
    }, TOGETHER_MS);
    this.gathering.set(key, { more, timer });
    if (!before) this.show(notice);
  }
}

/** The last file stands for all of them: a click shows it in the folder they are in. */
function together(last: TransferNotice, count: number): TransferNotice {
  return { ...last, body: last.showRowId === null ? `Sent ${count} more files to ${last.deviceName}` : `${last.deviceName} sent ${count} more files` };
}

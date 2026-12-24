/**
 * How many file.* requests one paired device may make. What counts is what it leaves open: a
 * request gets its place back once its file has arrived, so a phone that sends what it announced
 * never runs out, however many files it has, while one that only announces is soon held back. A
 * ceiling for all requests together stops a flood of files that do arrive.
 */
import { Throttle } from '../env/throttle';
import { rateLimited } from '../errors';
import type { RateLimit } from '../rateLimit';

/** Requests whose files have not arrived: 64 at once, then 4 a second. */
export const FILE_REQUEST_RATE: RateLimit = { burst: 64, refillMs: 250 };
/**
 * All requests: 1,000 at once, then 250 a second. No phone gets there by moving files: the most
 * measured was 138 small files a second, with no Wi-Fi in between (docs/file-transfer.md).
 */
export const FILE_REQUEST_CEILING: RateLimit = { burst: 1000, refillMs: 4 };

export class RequestAllowance {
  private readonly unfinished: Throttle;
  private readonly all: Throttle;

  constructor(now: () => number) {
    this.unfinished = new Throttle(FILE_REQUEST_RATE, now);
    this.all = new Throttle(FILE_REQUEST_CEILING, now);
  }

  /**
   * Spends one request, or throws the refusal that says how long to wait. A cancel (`opensNothing`)
   * counts for the ceiling only: a phone may always end what it has open.
   */
  take(opensNothing = false): void {
    const waitMs = Math.max(opensNothing ? 0 : this.unfinished.retryAfterMs(), this.all.retryAfterMs());
    if (waitMs > 0) throw rateLimited('This device is sending file requests too fast. Wait a moment and try again.', waitMs);
    if (!opensNothing) this.unfinished.tryTake();
    this.all.tryTake();
  }

  /** So many requests came to a good end. */
  giveBack(requests: number): void {
    this.unfinished.giveBack(requests);
  }
}

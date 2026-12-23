/**
 * Runs a task at most once per interval: the first request runs at once, later ones within the
 * interval are folded into one run at its end. Transfer progress uses it so the window redraws a
 * few times a second, not on every progress event of every transfer.
 */
export interface Timers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
  now(): number;
}

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
  now: () => performance.now(),
};

export class Throttle {
  private lastRunAt = -Infinity;
  private pending: unknown = null;
  private readonly task: () => void;
  private readonly intervalMs: number;
  private readonly timers: Timers;

  constructor(task: () => void, intervalMs: number, timers: Timers = realTimers) {
    this.task = task;
    this.intervalMs = intervalMs;
    this.timers = timers;
  }

  request(): void {
    if (this.pending !== null) return;
    const rawWait = this.lastRunAt + this.intervalMs - this.timers.now();
    // Clamp in case an injected or wall clock stepped backwards.
    const wait = Math.max(0, Math.min(rawWait, this.intervalMs));
    if (wait <= 0) return this.run();
    this.pending = this.timers.set(() => this.run(), wait);
  }

  /** The task just ran by another way (a full publish): a pending run is no longer needed. */
  ranAnyway(): void {
    if (this.pending !== null) this.timers.clear(this.pending);
    this.pending = null;
    this.lastRunAt = this.timers.now();
  }

  private run(): void {
    this.pending = null;
    this.lastRunAt = this.timers.now();
    this.task();
  }
}

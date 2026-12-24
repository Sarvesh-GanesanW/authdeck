/**
 * When a computer may be asked again after it said "too many", or after a request broke off. A
 * computer tells how long to wait; one before 0.6.1 doesn't, and is asked after waits that grow. Pure.
 */

/** The waits after one refusal in a row, two, three…, when nobody says how long. */
export const RETRY_WAITS_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;
/** Whatever a computer says, it is asked again no sooner than this and no later than that. */
const SHORTEST_WAIT_MS = 50;
export const LONGEST_WAIT_MS = 60_000;

export class Holds {
  private readonly held = new Map<string, { until: number; refusals: number }>();

  /** The computer's files wait from [now] on, as long as it told, or for the next of the growing waits. */
  hold(agentId: string, now: number, toldMs?: number): void {
    const before = this.held.get(agentId);
    const refusals = before?.refusals ?? 0;
    // Requests sent together are refused together: that is one refusal, not three.
    const stillHeld = this.msLeft(agentId, now) > 0;
    if (stillHeld && toldMs === undefined) return;
    const told = toldMs === undefined ? undefined : Math.min(Math.max(toldMs, SHORTEST_WAIT_MS), LONGEST_WAIT_MS);
    const wait = told ?? RETRY_WAITS_MS[Math.min(refusals, RETRY_WAITS_MS.length - 1)]!;
    this.held.set(agentId, { until: Math.max(now + wait, stillHeld ? before!.until : 0), refusals: stillHeld ? refusals : refusals + 1 });
  }

  /** The computer took a request, or came back: the next refusal is the first again. */
  release(agentId: string): void {
    this.held.delete(agentId);
  }

  /** How long this computer's files still wait; 0 when they don't. */
  msLeft(agentId: string, now: number): number {
    const left = (this.held.get(agentId)?.until ?? 0) - now;
    // More than the longest wait means that the phone's clock was set back: then nobody waits.
    return left > 0 && left <= LONGEST_WAIT_MS ? left : 0;
  }

  /** How often in a row this computer was held without taking anything in between. */
  refusals(agentId: string): number {
    return this.held.get(agentId)?.refusals ?? 0;
  }

  /** A computer was held and has taken nothing since. */
  get any(): boolean {
    return this.held.size > 0;
  }
}

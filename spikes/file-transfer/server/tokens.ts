/**
 * Transfer tokens. The agent issues one over the Noise link for one device and one transfer; the
 * device sends it as `Authorization: Bearer` on the HTTPS port. Only its SHA-256 is kept, so the
 * table holds nothing a reader could replay. A token expires after a quiet spell and at a hard
 * deadline, and dies when its transfer finishes; a device that still needs one asks for a new one.
 */
import crypto from 'node:crypto';

export const TOKEN_PREFIX = 'ft1_';
const TOKEN_BYTES = 32;
export const DEFAULT_IDLE_MS = 2 * 60 * 1000;
export const DEFAULT_LIFETIME_MS = 60 * 60 * 1000;

export interface Grant {
  transferId: string;
  deviceId: string;
}

interface Entry extends Grant {
  idleExpiresAt: number;
  hardExpiresAt: number;
  isRevoked: boolean;
}

export type TokenRefusal = 'token_missing' | 'token_unknown' | 'token_expired' | 'token_used' | 'token_wrong_transfer';

export type TokenCheck = { ok: true; grant: Grant } | { ok: false; refusal: TokenRefusal };

export interface TokenTimes {
  idleMs: number;
  lifetimeMs: number;
}

const digest = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

export class TokenStore {
  private readonly entries = new Map<string, Entry>();
  private readonly times: TokenTimes;
  private readonly now: () => number;

  constructor(times: TokenTimes, now: () => number = Date.now) {
    this.times = times;
    this.now = now;
  }

  issue(grant: Grant): string {
    const token = TOKEN_PREFIX + crypto.randomBytes(TOKEN_BYTES).toString('base64url');
    const issuedAt = this.now();
    this.entries.set(digest(token), {
      ...grant,
      idleExpiresAt: issuedAt + this.times.idleMs,
      hardExpiresAt: issuedAt + this.times.lifetimeMs,
      isRevoked: false,
    });
    return token;
  }

  /** Checks a bearer token for `transferId` and, when it passes, extends its quiet-spell deadline. */
  check(token: string | undefined, transferId: string): TokenCheck {
    if (!token) return { ok: false, refusal: 'token_missing' };
    const entry = this.entries.get(digest(token));
    if (!entry) return { ok: false, refusal: 'token_unknown' };
    if (entry.isRevoked) return { ok: false, refusal: 'token_used' };
    const now = this.now();
    if (now >= entry.idleExpiresAt || now >= entry.hardExpiresAt) return { ok: false, refusal: 'token_expired' };
    if (entry.transferId !== transferId) return { ok: false, refusal: 'token_wrong_transfer' };
    entry.idleExpiresAt = now + this.times.idleMs;
    return { ok: true, grant: { transferId: entry.transferId, deviceId: entry.deviceId } };
  }

  /** Ends every token of a transfer. They stay listed as used until they would have expired. */
  revokeTransfer(transferId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.transferId === transferId) entry.isRevoked = true;
    }
  }

  /** Forgets entries past their hard deadline, so the table stays small. */
  sweep(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (now >= entry.hardExpiresAt) this.entries.delete(key);
    }
  }
}

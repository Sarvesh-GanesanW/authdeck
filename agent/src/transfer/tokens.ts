/**
 * Transfer tokens. The agent issues one over the Noise link for one device and one transfer; the
 * device sends it as `Authorization: Bearer` on the transfer port. Only its SHA-256 is kept, so
 * the table holds nothing a reader could replay, and lookup by hash leaks no timing about the
 * token. A token ends after a quiet spell, at a hard deadline, and when its transfer ends.
 */
import crypto from 'node:crypto';

export const TOKEN_PREFIX = 'ft1_';
const TOKEN_BYTES = 32;
export const TOKEN_IDLE_MS = 15 * 60 * 1000;
export const TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1000;

export interface Grant {
  transferId: string;
  deviceId: string;
}

interface Entry extends Grant {
  idleExpiresAt: number;
  hardExpiresAt: number;
  isRevoked: boolean;
  /** The device was unpaired: the token is refused as not allowed, so the device stops instead of asking again. */
  isDeviceUnpaired: boolean;
}

export type TokenRefusal = 'token_missing' | 'token_unknown' | 'token_expired' | 'token_used' | 'token_wrong_transfer' | 'device_unpaired';

export type TokenCheck = { ok: true; grant: Grant } | { ok: false; refusal: TokenRefusal };

export interface TokenTimes {
  idleMs: number;
  lifetimeMs: number;
}

const digest = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

export class TokenStore {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly times: TokenTimes = { idleMs: TOKEN_IDLE_MS, lifetimeMs: TOKEN_LIFETIME_MS },
    private readonly now: () => number = Date.now,
  ) {}

  issue(grant: Grant): string {
    const token = TOKEN_PREFIX + crypto.randomBytes(TOKEN_BYTES).toString('base64url');
    const issuedAt = this.now();
    this.entries.set(digest(token), {
      ...grant,
      idleExpiresAt: issuedAt + this.times.idleMs,
      hardExpiresAt: issuedAt + this.times.lifetimeMs,
      isRevoked: false,
      isDeviceUnpaired: false,
    });
    return token;
  }

  /** Checks a bearer token for `transferId` and, when it passes, extends its quiet-spell deadline. */
  check(token: string | undefined, transferId: string): TokenCheck {
    if (!token) return { ok: false, refusal: 'token_missing' };
    const entry = this.entries.get(digest(token));
    if (!entry) return { ok: false, refusal: 'token_unknown' };
    if (entry.isDeviceUnpaired) return { ok: false, refusal: 'device_unpaired' };
    if (entry.isRevoked) return { ok: false, refusal: 'token_used' };
    const now = this.now();
    if (now >= entry.idleExpiresAt || now >= entry.hardExpiresAt) return { ok: false, refusal: 'token_expired' };
    if (entry.transferId !== transferId) return { ok: false, refusal: 'token_wrong_transfer' };
    entry.idleExpiresAt = now + this.times.idleMs;
    return { ok: true, grant: { transferId: entry.transferId, deviceId: entry.deviceId } };
  }

  /**
   * The same check for a finish that may be the second one, sent because the reply to the first was
   * lost: the token its transfer ended with still counts there, and nowhere else.
   */
  checkFinish(token: string | undefined, transferId: string): TokenCheck {
    const entry = token ? this.entries.get(digest(token)) : undefined;
    if (!entry?.isRevoked || entry.isDeviceUnpaired || entry.transferId !== transferId) return this.check(token, transferId);
    return { ok: true, grant: { transferId, deviceId: entry.deviceId } };
  }

  /** Ends every token of a transfer. They stay listed as used until they would have expired. */
  revokeTransfer(transferId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.transferId === transferId) entry.isRevoked = true;
    }
  }

  /** Ends every token of an unpaired device. */
  revokeDevice(deviceId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.deviceId === deviceId) entry.isDeviceUnpaired = true;
    }
  }

  /** Forgets entries past their deadlines, so the table stays small. */
  sweep(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (now >= entry.hardExpiresAt || now >= entry.idleExpiresAt) this.entries.delete(key);
    }
  }
}

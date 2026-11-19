/**
 * Socket limits on the transfer port. Every TCP connection counts from its first byte; once a
 * request on it shows a valid token, it belongs to that token's device. A device may hold at most
 * MAX_SOCKETS_PER_DEVICE, and the port at most MAX_SOCKETS. Connections that never showed a token
 * are capped per address too, and the oldest of them makes room for a newcomer, so a stranger
 * holding sockets open can't keep a paired phone out.
 */
export const MAX_SOCKETS = 32;
export const MAX_SOCKETS_PER_DEVICE = 8;
export const MAX_UNPROVEN_PER_ADDRESS = 8;

interface Connection {
  address: string;
  since: number;
  deviceId: string | null;
  close: () => void;
}

/** A TCP connection's identity, the same for the raw socket and the TLS socket over it. */
export const connectionKey = (address: string | undefined, port: number | undefined): string => `${address ?? '?'}|${port ?? 0}`;

export class ConnectionLimits {
  private readonly connections = new Map<string, Connection>();

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.connections.size;
  }

  /** A new connection: true when it may stay. May close older unproven connections to make room. */
  admit(key: string, address: string, close: () => void): boolean {
    const unproven = [...this.connections.entries()].filter(([, c]) => c.deviceId === null);
    const fromAddress = unproven.filter(([, c]) => c.address === address);
    if (fromAddress.length >= MAX_UNPROVEN_PER_ADDRESS) this.evictOldest(fromAddress);
    if (this.connections.size >= MAX_SOCKETS) {
      const stillUnproven = unproven.filter(([k]) => this.connections.has(k));
      if (stillUnproven.length === 0) return false;
      this.evictOldest(stillUnproven);
    }
    this.connections.set(key, { address, since: this.now(), deviceId: null, close });
    return true;
  }

  release(key: string): void {
    this.connections.delete(key);
  }

  /** A request on the connection showed `deviceId`'s token. False when that device already holds its limit. */
  claim(key: string, deviceId: string): boolean {
    const connection = this.connections.get(key);
    if (!connection) return false;
    if (connection.deviceId === deviceId) return true;
    const held = [...this.connections.values()].filter((c) => c.deviceId === deviceId).length;
    if (held >= MAX_SOCKETS_PER_DEVICE) return false;
    connection.deviceId = deviceId;
    return true;
  }

  /** Closes every connection a device holds (it was unpaired). */
  closeDevice(deviceId: string): void {
    for (const [key, connection] of this.connections) {
      if (connection.deviceId !== deviceId) continue;
      this.connections.delete(key);
      connection.close();
    }
  }

  closeAll(): void {
    for (const connection of this.connections.values()) connection.close();
    this.connections.clear();
  }

  private evictOldest(candidates: [string, Connection][]): void {
    const [key, oldest] = candidates.reduce((a, b) => (b[1].since < a[1].since ? b : a));
    this.connections.delete(key);
    oldest.close();
  }
}

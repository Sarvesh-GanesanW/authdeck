/**
 * Socket limits on the transfer port. Every TCP connection counts from its first byte; once a
 * request on it shows a valid token, it belongs to that token's device. A device may hold at most
 * MAX_SOCKETS_PER_DEVICE, and the port at most MAX_SOCKETS. Connections that never showed a token
 * ("unproven") are capped per address. When the port is full, a newcomer makes room by closing
 * the oldest unproven connection of the address holding the most unproven ones: a neighbour
 * opening sockets from a few addresses only ever closes its own, and a phone mid-handshake (one
 * unproven socket from its address) is closed only when every address holds as few as it does,
 * that is when the neighbour brings about MAX_SOCKETS addresses (docs/file-transfer.md).
 */
export const MAX_SOCKETS = 256;
/**
 * The phone runs at most 3 transfers at once (uploads and downloads together) with 4 connections
 * each: 12, with room for a transfer's connections that are closing while the next one opens.
 */
export const MAX_SOCKETS_PER_DEVICE = 16;
export const MAX_UNPROVEN_PER_ADDRESS = 8;

interface Connection {
  address: string;
  since: number;
  deviceId: string | null;
  close: () => void;
}

/** A TCP connection's identity, the same for the raw socket and the TLS socket over it. */
export const connectionKey = (address: string | undefined, port: number | undefined): string => `${address ?? '?'}|${port ?? 0}`;

const oldestSince = (list: [string, Connection][]): number => Math.min(...list.map(([, c]) => c.since));

export class ConnectionLimits {
  private readonly connections = new Map<string, Connection>();

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.connections.size;
  }

  /** A new connection: true when it may stay. May close older unproven connections to make room. */
  admit(key: string, address: string, close: () => void): boolean {
    if (!address || this.connections.has(key)) return false;
    const fromAddress = this.unprovenByAddress().get(address) ?? [];
    if (fromAddress.length >= MAX_UNPROVEN_PER_ADDRESS) this.evictOldest(fromAddress);
    if (this.connections.size >= MAX_SOCKETS) {
      const crowded = this.mostUnproven();
      if (!crowded) return false;
      this.evictOldest(crowded);
    }
    this.connections.set(key, { address, since: this.now(), deviceId: null, close });
    return true;
  }

  release(key: string, close?: () => void): void {
    if (close !== undefined && this.connections.get(key)?.close !== close) return;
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

  private unprovenByAddress(): Map<string, [string, Connection][]> {
    const byAddress = new Map<string, [string, Connection][]>();
    for (const entry of this.connections) {
      if (entry[1].deviceId !== null) continue;
      const list = byAddress.get(entry[1].address) ?? [];
      list.push(entry);
      byAddress.set(entry[1].address, list);
    }
    return byAddress;
  }

  /** The unproven connections of the address holding the most; on a tie, the one holding the oldest. */
  private mostUnproven(): [string, Connection][] | undefined {
    let crowded: [string, Connection][] | undefined;
    for (const list of this.unprovenByAddress().values()) {
      const isMore = !crowded || list.length > crowded.length;
      const isOlderTie = crowded !== undefined && list.length === crowded.length && oldestSince(list) < oldestSince(crowded);
      if (isMore || isOlderTie) crowded = list;
    }
    return crowded;
  }

  private evictOldest(candidates: [string, Connection][]): void {
    const [key, oldest] = candidates.reduce((a, b) => (b[1].since < a[1].since ? b : a));
    this.connections.delete(key);
    oldest.close();
  }
}

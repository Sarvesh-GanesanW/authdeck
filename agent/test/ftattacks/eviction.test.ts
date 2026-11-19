/**
 * PoC: a network neighbour with a few IPv4 addresses keeps a paired phone off the transfer port.
 *
 * connections.ts admit(): unproven connections are capped at 8 per address, and when the port
 * holds 32 the oldest unproven connection is closed for the newcomer. A neighbour holding 8
 * unproven sockets from each of 4 addresses fills the port; every new socket it opens then
 * closes the oldest unproven one. A phone's fresh connection is unproven until its TLS handshake
 * and first request finish, so a neighbour that opens sockets faster than 32 per handshake time
 * closes every phone connection before it can show its token. The doc says a stranger "can't keep
 * a paired phone out".
 *
 * Driven against ConnectionLimits directly: one machine can't hold 4 IPv4 source addresses on
 * loopback without aliases (which would touch the system), and the decision is all in admit().
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConnectionLimits, MAX_SOCKETS, MAX_UNPROVEN_PER_ADDRESS } from '../../src/transfer/connections';

describe('connection eviction', () => {
  it('a phone connection mid-handshake survives a stranger opening sockets from 4 addresses (fails while it is evicted)', () => {
    let now = 0;
    const limits = new ConnectionLimits(() => now);
    const attackerAddresses = ['192.168.1.50', '192.168.1.51', '192.168.1.52', '192.168.1.53'];
    let attackerPort = 10_000;
    const openAttackerSocket = (address: string) => {
      const key = `${address}|${attackerPort++}`;
      limits.admit(key, address, () => limits.release(key));
    };
    // 8 per address × 4 addresses = 32 unproven sockets (the whole port when it held 32).
    for (const address of attackerAddresses) for (let i = 0; i < MAX_UNPROVEN_PER_ADDRESS; i++) openAttackerSocket(address);
    assert.equal(limits.size, attackerAddresses.length * MAX_UNPROVEN_PER_ADDRESS);

    // The phone dials; its TLS handshake and first request take ~50 ms on Wi-Fi.
    now += 1;
    let phoneClosed = false;
    const phoneKey = '192.168.1.20|50000';
    const admitted = limits.admit(phoneKey, '192.168.1.20', () => {
      phoneClosed = true;
      limits.release(phoneKey);
    });
    // The neighbour opens 40 sockets during that handshake (800 per second), round-robin.
    for (let i = 0; i < 40; i++) {
      now += 1;
      openAttackerSocket(attackerAddresses[i % attackerAddresses.length]!);
    }
    // The phone's first request arrives with a valid token.
    const claimed = limits.claim(phoneKey, 'phone');
    console.log(`phone admitted=${admitted}, closed before its request=${phoneClosed}, claim=${claimed}`);
    assert.equal(phoneClosed, false, 'the stranger closed the paired phone\'s connection');
    assert.equal(claimed, true);
  });

  for (const addressCount of [16, 64]) {
    it(`a phone gets in against a stranger opening sockets from ${addressCount} addresses as fast as it can`, () => {
      let now = 0;
      const limits = new ConnectionLimits(() => now);
      const attackerAddresses = Array.from({ length: addressCount }, (_, i) => `10.66.${Math.floor(i / 250)}.${(i % 250) + 1}`);
      let attackerPort = 20_000;
      const flood = (count: number) => {
        for (let i = 0; i < count; i++) {
          now += 1;
          const address = attackerAddresses[i % attackerAddresses.length]!;
          const key = `${address}|${attackerPort++}`;
          limits.admit(key, address, () => limits.release(key));
        }
      };
      flood(MAX_SOCKETS * 4);
      let phoneClosed = false;
      const phoneKey = '192.168.1.20|50001';
      const admitted = limits.admit(phoneKey, '192.168.1.20', () => {
        phoneClosed = true;
        limits.release(phoneKey);
      });
      flood(MAX_SOCKETS * 4);
      assert.equal(admitted, true);
      assert.equal(phoneClosed, false, 'the stranger closed the paired phone\'s connection');
      assert.equal(limits.claim(phoneKey, 'phone'), true);
    });
  }
});

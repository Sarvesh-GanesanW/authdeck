/** Forget on a computer reaches whoever keeps things for it (the transfer controller), after the pairing is gone. */
import '../native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ConnectionManager } from '../../src/net/connection';
import type { Computer } from '../../src/state/model';
import { useStore } from '../../src/state/store';

const MAC: Computer = { agentId: 'mac', name: 'Mac', platform: 'macos', hosts: ['192.168.1.20'], port: 9, linkKey: 'k', pairedAt: 1 };

describe('forgetting a computer', () => {
  it('runs every forget listener with its id once the pairing is removed, until unsubscribed', async () => {
    useStore.setState({ computers: [MAC], activeId: null });
    const manager = new ConnectionManager(async () => [], async () => null);
    const heard: { agentId: string; stillPaired: boolean }[] = [];
    const off = manager.onForgetComputer(async (agentId) => {
      heard.push({ agentId, stillPaired: useStore.getState().computers.some((c) => c.agentId === agentId) });
    });

    await manager.forgetComputer('mac');
    assert.deepEqual(heard, [{ agentId: 'mac', stillPaired: false }]);

    off();
    await manager.forgetComputer('mac');
    assert.equal(heard.length, 1);
  });
});

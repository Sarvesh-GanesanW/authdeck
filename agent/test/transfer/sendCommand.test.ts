/** The agent's side of `authdeck send`, with the transfers stubbed: device choice, states, and stopping. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { EnvCommandFailure, type SocketRequest } from '../../src/env/socketServer';
import type { EnvSocketProgress } from '../../src/envSocketContract';
import type { TransferEvent } from '../../src/events';
import { canReceiveFiles, RECENTLY_SEEN_MS, receivingDevices, type ReceiverCandidate } from '../../src/transfer/receivers';
import { chooseReceiver, handleSend, type SendDeps } from '../../src/transfer/sendCommand';

const NOW = Date.parse('2026-11-19T12:00:00Z');
const seen = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const device = (deviceId: string, deviceName: string, extra: Partial<ReceiverCandidate> = {}): ReceiverCandidate => ({
  deviceId,
  deviceName,
  form: 'phone',
  canConnect: true,
  connected: true,
  lastSeenAt: seen(0),
  ...extra,
});

describe('which devices can receive files', () => {
  it('a connected or recently seen phone or tablet; never the deck, a pairing that must be redone, or one long gone', () => {
    assert.equal(canReceiveFiles(device('a', 'Pixel'), NOW), true);
    assert.equal(canReceiveFiles(device('a', 'iPad', { form: 'tablet', connected: false, lastSeenAt: seen(RECENTLY_SEEN_MS) }), NOW), true);
    assert.equal(canReceiveFiles(device('a', 'Old', { connected: false, lastSeenAt: seen(RECENTLY_SEEN_MS + 1) }), NOW), false);
    assert.equal(canReceiveFiles(device('a', 'Deck', { form: 'computer' }), NOW), false);
    assert.equal(canReceiveFiles(device('a', 'Legacy', { canConnect: false }), NOW), false);
    assert.equal(canReceiveFiles(device('a', 'Unknown form', { form: undefined }), NOW), true, 'pairings from older apps have no form');
  });

  it('lists connected ones first, then by name', () => {
    const list = receivingDevices([device('b', 'Zed', { connected: false }), device('c', 'Bee'), device('a', 'Ann', { connected: false })], NOW);
    assert.deepEqual(list.map((d) => d.deviceName), ['Bee', 'Ann', 'Zed']);
  });
});

describe('chooseReceiver', () => {
  const failureOf = (run: () => unknown) => {
    try {
      run();
    } catch (err) {
      assert.ok(err instanceof EnvCommandFailure);
      return err.error;
    }
    assert.fail('expected a failure');
  };

  it('takes the only receiver; refuses none, or several without a name', () => {
    assert.equal(chooseReceiver([device('a', 'Pixel 8'), device('d', 'Deck', { form: 'computer' })], null, NOW).deviceId, 'a');
    assert.deepEqual(failureOf(() => chooseReceiver([], null, NOW)), { code: 'no-receiver' });
    assert.deepEqual(failureOf(() => chooseReceiver([device('a', 'Pixel 8'), device('b', 'iPad')], null, NOW)), { code: 'several-receivers', devices: ['iPad', 'Pixel 8'] });
  });

  it('--device matches a name in any case, even one offline for weeks; never the deck', () => {
    const devices = [device('a', 'Pixel 8', { connected: false, lastSeenAt: seen(RECENTLY_SEEN_MS * 3) }), device('d', 'Deck', { form: 'computer' })];
    assert.equal(chooseReceiver(devices, ' pixel 8 ', NOW).deviceId, 'a');
    assert.equal(failureOf(() => chooseReceiver(devices, 'deck', NOW)).code, 'unknown-receiver');
    assert.equal(failureOf(() => chooseReceiver([device('a', 'Phone'), device('b', 'phone')], 'PHONE', NOW)).code, 'failed', 'two devices with one name');
  });
});

/** A stubbed agent whose events the test sends by hand. */
function stubAgent(devices: ReceiverCandidate[]) {
  let listener: ((event: TransferEvent) => void) | null = null;
  const offered: string[] = [];
  const cancelled: string[] = [];
  const deps: SendDeps = {
    devices: () => devices,
    offerToDevice: async (_deviceId, file) => {
      if (file.endsWith('bad')) throw new Error('bad is not a file that can be read.');
      offered.push(file);
      return { offerId: `offer-${offered.length}`, name: file.slice(1), size: 10 };
    },
    cancelOnComputer: async (id) => {
      cancelled.push(id);
      return true;
    },
    subscribe: (heard) => {
      listener = heard;
      return () => (listener = null);
    },
    now: () => NOW,
  };
  const emit = (event: TransferEvent) => listener?.(event);
  const label = (offerId: string) => ({ offerId, deviceId: 'a', name: 'x', size: 10 });
  const transfer = (transferId: string) => ({ transferId, deviceId: 'a', direction: 'download' as const, name: 'x' });
  return { deps, offered, cancelled, emit, label, transfer, listening: () => listener !== null };
}

function request(paths: string[], abort = new AbortController()) {
  const progress: EnvSocketProgress[] = [];
  const socketRequest: SocketRequest = { id: 'request-1', method: 'send', params: { paths, device: null }, progress: (p) => progress.push(p), signal: abort.signal };
  return { socketRequest, progress, abort };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('handleSend', () => {
  it('reports waiting, sending with bytes, and done, then answers with every file', async () => {
    const agent = stubAgent([device('a', 'Pixel 8', { connected: false })]);
    const { socketRequest, progress } = request(['/one', '/two']);
    const answer = handleSend(agent.deps, socketRequest);
    await tick();
    agent.emit({ type: 'transfer.offerEnded', ...agent.label('offer-1'), outcome: 'accepted', transferId: 't1' });
    agent.emit({ type: 'transfer.progress', ...agent.transfer('t1'), bytesDone: 4, bytesTotal: 10, bytesPerSecond: 100 });
    agent.emit({ type: 'transfer.ended', ...agent.transfer('t1'), outcome: 'done' });
    agent.emit({ type: 'transfer.offerEnded', ...agent.label('offer-2'), outcome: 'declined' });
    const result = await answer;
    assert.deepEqual(result.files.map((f) => [f.name, f.state, f.bytesDone]), [['one', 'done', 10], ['two', 'declined', 0]]);
    assert.equal(result.device, 'Pixel 8');
    const states = progress.map((p) => (p.stage === 'sending' ? `${p.file.name}:${p.file.state}:${p.file.bytesDone}:${p.connected}` : 'asking'));
    assert.deepEqual(states, ['one:waiting:0:false', 'two:waiting:0:false', 'one:sending:0:false', 'one:sending:4:false', 'one:done:10:false', 'two:declined:0:false']);
    assert.equal(agent.listening(), false, 'stops listening once answered');
  });

  it('closing the socket withdraws the offers and stops the downloads still open', async () => {
    const agent = stubAgent([device('a', 'Pixel 8')]);
    const { socketRequest, abort } = request(['/one', '/two']);
    const answer = handleSend(agent.deps, socketRequest);
    await tick();
    agent.emit({ type: 'transfer.offerEnded', ...agent.label('offer-1'), outcome: 'accepted', transferId: 't1' });
    abort.abort();
    await answer;
    assert.deepEqual(agent.cancelled.sort(), ['offer-2', 't1']);
  });

  it('a file the agent refuses withdraws the ones already offered and says why', async () => {
    const agent = stubAgent([device('a', 'Pixel 8')]);
    const { socketRequest } = request(['/one', '/bad']);
    await assert.rejects(handleSend(agent.deps, socketRequest), (err: EnvCommandFailure) => err.error.code === 'failed' && /bad is not a file/.test((err.error as { detail: string }).detail));
    assert.deepEqual(agent.cancelled, ['offer-1']);
  });

  it('refuses relative paths and empty lists as usage', async () => {
    const agent = stubAgent([device('a', 'Pixel 8')]);
    for (const paths of [[], ['relative.txt']]) {
      await assert.rejects(handleSend(agent.deps, request(paths).socketRequest), (err: EnvCommandFailure) => err.error.code === 'usage');
    }
    assert.deepEqual(agent.offered, []);
  });

  it('a rejecting cancelOnComputer during abort or rollback never triggers an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      const agent = stubAgent([device('a', 'Pixel 8')]);
      agent.deps.cancelOnComputer = async () => {
        throw new Error('disk failure');
      };
      // Case 1: abort while an offer is open.
      const { socketRequest, abort } = request(['/one']);
      const answer = handleSend(agent.deps, socketRequest);
      await tick();
      abort.abort();
      await answer;
      // Case 2: second file fails, triggering rollback cancelOpen.
      await assert.rejects(handleSend(agent.deps, request(['/one', '/bad']).socketRequest));
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

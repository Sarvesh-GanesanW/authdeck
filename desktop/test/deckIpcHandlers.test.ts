import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { IpcMainInvokeEvent } from 'electron';
import { DECK_IPC, DECK_REQUEST_CHANNELS } from '../src/shared/deckIpc.ts';
import { registerDeckIpc, type DeckHandlers } from '../src/main/deck/deckIpcHandlers.ts';

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>;

function setUp() {
  const registered = new Map<string, Listener>();
  const calls: unknown[][] = [];
  const record = (name: string) => (...args: unknown[]) => {
    calls.push([name, ...args]);
    return name;
  };
  const handlers = {
    isFromDeck: (event: IpcMainInvokeEvent) => (event as unknown as { deck: boolean }).deck,
    resetGate: { check: () => undefined },
    agent: { address: record('address'), pairingTicket: record('pairingTicket'), pairingDone: record('pairingDone'), askToPairAgain: record('askToPairAgain') },
    secrets: { protection: record('protection'), get: record('get'), set: record('set'), delete: record('delete') },
    files: { readText: record('readText'), writeText: record('writeText'), list: record('list'), remove: record('remove'), removeFolder: record('removeFolder') },
    lock: { state: record('state'), confirm: record('confirm'), setPasscode: record('setPasscode'), setEnabled: record('setEnabled'), relock: record('relock') },
    window: { requestAttention: record('requestAttention'), protectContent: record('protectContent'), isVisible: record('isVisible') },
    clipboard: { writeSecret: record('writeSecret') },
    deck: { askToReset: record('askToReset') },
  } as unknown as DeckHandlers;
  registerDeckIpc({ handle: (channel: string, listener: Listener) => void registered.set(channel, listener) } as never, handlers);
  return { registered, calls };
}

const fromDeck = { deck: true } as unknown as IpcMainInvokeEvent;
const fromElsewhere = { deck: false } as unknown as IpcMainInvokeEvent;

describe('deck IPC handlers', () => {
  it('answers every request channel and no event channel', () => {
    const { registered } = setUp();
    assert.deepEqual([...registered.keys()].sort(), [...DECK_REQUEST_CHANNELS].sort());
    assert.ok(!registered.has(DECK_IPC.lockRelocked));
  });

  it('passes the arguments through to the right handler', async () => {
    const { registered, calls } = setUp();
    assert.equal(await registered.get(DECK_IPC.secretsSet)!(fromDeck, 'authdeck_link_v1', 'v'), 'set');
    assert.equal(await registered.get(DECK_IPC.filesWriteText)!(fromDeck, 'a.json', 'x', { append: true }), 'writeText');
    assert.deepEqual(calls, [
      ['set', 'authdeck_link_v1', 'v'],
      ['writeText', 'a.json', 'x', { append: true }],
    ]);
  });

  it('refuses every channel to anything but the deck page', async () => {
    const { registered, calls } = setUp();
    for (const [channel, listener] of registered) await assert.rejects(listener(fromElsewhere, 'authdeck_link_v1'), /Only the AuthDeck deck window/, channel);
    assert.deepEqual(calls, []);
  });
});

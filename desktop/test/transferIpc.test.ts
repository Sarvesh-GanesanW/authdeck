/** The agent window's transfer channels: only from the agent window, and only well-formed arguments. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { IpcMainEvent } from 'electron';
import { MAX_DROPPED_FILES, droppedPaths, registerTransferIpc } from '../src/main/transferIpc.ts';
import { IPC } from '../src/shared/state.ts';

type Listener = (event: IpcMainEvent, ...args: unknown[]) => void;

function setUp(options: { failSend?: boolean } = {}) {
  const registered = new Map<string, Listener>();
  const calls: unknown[][] = [];
  const logs: string[] = [];
  registerTransferIpc({ on: (channel: string, listener: Listener) => void registered.set(channel, listener) } as never, {
    sending: {
      send: async (paths) => {
        calls.push(['send', paths]);
        if (options.failSend) throw new Error('boom');
      },
      pickAndSend: async () => void calls.push(['pickAndSend']),
      cancel: async (rowId) => void calls.push(['cancel', rowId]),
      showReceived: async (rowId) => void calls.push(['showReceived', rowId]),
    },
    isFromAgentWindow: (event) => (event as unknown as { agentWindow: boolean }).agentWindow,
    isAbsolute: (file) => file.startsWith('/'),
    log: (line) => logs.push(line),
  });
  return { registered, calls, logs };
}

const fromWindow = { agentWindow: true } as unknown as IpcMainEvent;
const fromElsewhere = { agentWindow: false } as unknown as IpcMainEvent;
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('transfer IPC', () => {
  it('answers its four channels, passing checked arguments through', async () => {
    const { registered, calls } = setUp();
    assert.deepEqual([...registered.keys()].sort(), [IPC.cancelTransfer, IPC.pickFilesToSend, IPC.sendFiles, IPC.showReceivedFile].sort());
    registered.get(IPC.sendFiles)!(fromWindow, ['/Users/ada/a.jpg', '/Users/ada/b.pdf']);
    registered.get(IPC.pickFilesToSend)!(fromWindow);
    registered.get(IPC.cancelTransfer)!(fromWindow, 'o1');
    registered.get(IPC.showReceivedFile)!(fromWindow, 't1');
    await settle();
    assert.deepEqual(calls, [['send', ['/Users/ada/a.jpg', '/Users/ada/b.pdf']], ['pickAndSend'], ['cancel', 'o1'], ['showReceived', 't1']]);
  });

  it('ignores every channel from anything but the agent window', async () => {
    const { registered, calls } = setUp();
    for (const listener of registered.values()) listener(fromElsewhere, ['/a'], 'o1');
    await settle();
    assert.deepEqual(calls, []);
  });

  it('drops malformed arguments: relative paths, non-strings, too many files, bad row ids', async () => {
    const { registered, calls } = setUp();
    const send = registered.get(IPC.sendFiles)!;
    for (const bad of [[], ['relative.txt'], [42], '/a', Array(MAX_DROPPED_FILES + 1).fill('/a'), [`/${'a'.repeat(5000)}`]]) send(fromWindow, bad);
    for (const bad of [42, '', 'x'.repeat(65), null]) {
      registered.get(IPC.cancelTransfer)!(fromWindow, bad);
      registered.get(IPC.showReceivedFile)!(fromWindow, bad);
    }
    await settle();
    assert.deepEqual(calls, []);
    assert.deepEqual(droppedPaths(Array(MAX_DROPPED_FILES).fill('/a'), (f) => f.startsWith('/'))?.length, MAX_DROPPED_FILES);
  });

  it('logs a failure instead of leaving it unhandled', async () => {
    const { registered, logs } = setUp({ failSend: true });
    registered.get(IPC.sendFiles)!(fromWindow, ['/a']);
    await settle();
    assert.deepEqual(logs, [`File transfer: ${IPC.sendFiles} failed: boom`]);
  });
});

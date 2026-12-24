import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { buildSync } from 'esbuild';
import type { AgentOptions, RunningAgent } from '../../agent/src/agent.ts';
import type { AgentEvent } from '../../agent/src/events.ts';
import type { AgentHostDeps } from '../src/main/agentHost.ts';
import type { AgentStatus, ReceiveDirView, ReceiverView } from '../src/shared/state.ts';

interface LoadedAgentHostModule {
  AgentHost: new (
    home: string,
    hostAppName: string,
    onChange: (event?: AgentEvent) => void,
    notify?: (notice: unknown) => void,
    deps?: Partial<AgentHostDeps>,
  ) => {
    readonly running: RunningAgent | null;
    start(): Promise<void>;
    stop(): Promise<void>;
    agentStatus(): AgentStatus;
    receivers(): ReceiverView[];
    receiveDir(): string;
    receiveDirView(): ReceiveDirView | null;
    savedFile(rowId: string): { path: string; folder: string } | null;
  };
  PortInUseError: new (port: number) => Error & { port: number };
}

function loadAgentHost(): LoadedAgentHostModule {
  const resolveDir = path.resolve(import.meta.dirname, '..');
  const bundled = buildSync({
    stdin: {
      contents: `
        export { AgentHost } from './src/main/agentHost';
        export { PortInUseError } from '../agent/src/server';
      `,
      resolveDir,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
  });
  const code = bundled.outputFiles[0]!.text;
  const entry = path.join(resolveDir, 'src/main/agentHost.ts');
  const realRequire = createRequire(entry);
  const electronStub = {
    Notification: { isSupported: () => false },
  };
  const customRequire = (id: string) => (id === 'electron' ? electronStub : realRequire(id));
  const mod: { exports: unknown } = { exports: {} };
  new Function('exports', 'require', 'module', '__filename', '__dirname', code)(
    mod.exports,
    customRequire,
    mod,
    entry,
    path.dirname(entry),
  );
  return mod.exports as LoadedAgentHostModule;
}

function fakeRunningAgent(options: { transferPort?: number | null; connected?: string[] } = {}): { agent: RunningAgent; stops: () => number } {
  let stopCount = 0;
  const connected = new Set(options.connected ?? []);
  const agent = {
    transferPort: options.transferPort === undefined ? 47475 : options.transferPort,
    stop: async () => {
      stopCount++;
    },
    connectedDeviceIds: () => new Set(connected),
  } as unknown as RunningAgent;
  return { agent, stops: () => stopCount };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('AgentHost.start() concurrency and re-entry', () => {
  const { AgentHost, PortInUseError } = loadAgentHost();

  it('coalesces concurrent start() calls onto one startAgent() invocation and no-ops once running', async () => {
    let startCalls = 0;
    let changes = 0;
    const gate = deferred<RunningAgent>();
    const fake = fakeRunningAgent();

    const host = new AgentHost('/tmp/unused', 'AuthDeck Agent', () => {
      changes++;
    }, undefined, {
      carryOverLegacyHome: () => null,
      log: () => {},
      startAgent: async (_options: AgentOptions) => {
        startCalls++;
        return gate.promise;
      },
    });

    const first = host.start();
    const second = host.start();
    const third = host.start();
    assert.equal(second, first);
    assert.equal(third, first);

    // Wait a tick to ensure startAgent has actually been invoked once.
    await new Promise((r) => setImmediate(r));
    assert.equal(startCalls, 1);

    gate.resolve(fake.agent);
    await Promise.all([first, second, third]);

    assert.equal(host.running, fake.agent);
    assert.equal(startCalls, 1);

    const changesAfterStart = changes;
    await host.start();
    assert.equal(startCalls, 1, 'already running: start() must be a no-op');
    assert.equal(changes, changesAfterStart, 'already running: must not reset status or notify');
  });

  it('allows retrying after a failed start, while still coalescing concurrent retries', async () => {
    let startCalls = 0;
    const fake = fakeRunningAgent();
    const retryGate = deferred<RunningAgent>();

    const host = new AgentHost('/tmp/unused', 'AuthDeck Agent', () => {}, undefined, {
      carryOverLegacyHome: () => null,
      log: () => {},
      startAgent: async () => {
        startCalls++;
        if (startCalls === 1) throw new Error('bind failed');
        return retryGate.promise;
      },
    });

    await host.start();
    assert.equal(host.running, null);
    assert.deepEqual(host.agentStatus(), { state: 'failed', message: 'bind failed' });

    const retryA = host.start();
    const retryB = host.start();
    assert.equal(retryB, retryA);
    retryGate.resolve(fake.agent);
    await Promise.all([retryA, retryB]);

    assert.equal(startCalls, 2);
    assert.equal(host.running, fake.agent);
  });

  it('records port-in-use when startAgent fails with PortInUseError and coalesces concurrent callers', async () => {
    let startCalls = 0;
    const host = new AgentHost('/tmp/unused', 'AuthDeck Agent', () => {}, undefined, {
      carryOverLegacyHome: () => null,
      log: () => {},
      startAgent: async () => {
        startCalls++;
        throw new PortInUseError(7142);
      },
    });

    await Promise.all([host.start(), host.start()]);
    assert.equal(startCalls, 1);
    assert.equal(host.running, null);
    assert.deepEqual(host.agentStatus(), { state: 'port-in-use', port: 7142 });
  });

  it('prevents a rapid double-click from racing into a PortInUseError that overwrites the running agent', async () => {
    let startCalls = 0;
    const gate = deferred<RunningAgent>();
    const fake = fakeRunningAgent();
    const host = new AgentHost('/tmp/unused', 'AuthDeck Agent', () => {}, undefined, {
      carryOverLegacyHome: () => null,
      log: () => {},
      startAgent: async () => {
        startCalls++;
        if (startCalls > 1) throw new PortInUseError(7142);
        return gate.promise;
      },
    });

    const click1 = host.start();
    const click2 = host.start();
    gate.resolve(fake.agent);
    await Promise.all([click1, click2]);

    assert.equal(startCalls, 1);
    assert.equal(host.running, fake.agent);
    assert.notEqual(host.agentStatus().state, 'port-in-use');
  });

  it('stops a newly started agent if stop() is called while start() is still in flight', async () => {
    const gate = deferred<RunningAgent>();
    const fake = fakeRunningAgent();

    const host = new AgentHost('/tmp/unused', 'AuthDeck Agent', () => {}, undefined, {
      carryOverLegacyHome: () => null,
      log: () => {},
      startAgent: async () => gate.promise,
    });

    const startPromise = host.start();
    await new Promise((r) => setImmediate(r));
    const stopPromise = host.stop();

    gate.resolve(fake.agent);
    await Promise.all([startPromise, stopPromise]);

    assert.equal(host.running, null);
    assert.equal(fake.stops(), 1, 'in-flight agent must be stopped instead of leaked');

    // A later start after stop() should work normally.
    const next = fakeRunningAgent();
    const host2 = new AgentHost('/tmp/unused', 'AuthDeck Agent', () => {}, undefined, {
      carryOverLegacyHome: () => null,
      log: () => {},
      startAgent: async () => next.agent,
    });
    await host2.start();
    assert.equal(host2.running, next.agent);
    await host2.stop();
    assert.equal(host2.running, null);
    assert.equal(next.stops(), 1);
  });
});

function tempHomeWithConfig(config: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-agenthost-'));
  fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify(config));
  return dir;
}

describe('AgentHost file-transfer state', () => {
  const { AgentHost } = loadAgentHost();

  it('returns no receivers while the agent is stopped or file transfer is off', async () => {
    const home = tempHomeWithConfig({
      port: 7142,
      name: 'Work Mac',
      terminal: 'Terminal',
      devices: [
        {
          deviceId: 'pixel',
          deviceName: 'Pixel 8',
          form: 'phone',
          linkKey: 'k',
          pairedAt: '2026-01-01T00:00:00.000Z',
          lastSeenAt: new Date().toISOString(),
        },
      ],
    });
    try {
      const stoppedHost = new AgentHost(home, 'AuthDeck Agent', () => {}, undefined, {
        carryOverLegacyHome: () => null,
        log: () => {},
        startAgent: async () => fakeRunningAgent({ transferPort: null, connected: ['pixel'] }).agent,
      });
      assert.deepEqual(stoppedHost.receivers(), [], 'stopped agent offers no receivers');
      assert.equal(stoppedHost.receiveDirView(), null);

      await stoppedHost.start();
      assert.deepEqual(stoppedHost.receivers(), [], 'transferPort === null offers no receivers');
      assert.equal(stoppedHost.receiveDirView(), null);
      await stoppedHost.stop();

      const runningHost = new AgentHost(home, 'AuthDeck Agent', () => {}, undefined, {
        carryOverLegacyHome: () => null,
        log: () => {},
        startAgent: async () => fakeRunningAgent({ transferPort: 47475, connected: ['pixel'] }).agent,
      });
      await runningHost.start();
      assert.deepEqual(runningHost.receivers(), [{ deviceId: 'pixel', deviceName: 'Pixel 8', connected: true }]);
      assert.notEqual(runningHost.receiveDirView(), null);
      await runningHost.stop();
      assert.deepEqual(runningHost.receivers(), [], 'receivers clear again once stopped');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps event.receiveDir on finished uploads even when agent.json receiveDir changed mid-upload', async () => {
    const oldDir = path.join(os.tmpdir(), 'authdeck-old-receive');
    const newDir = path.join(os.tmpdir(), 'authdeck-new-receive');
    const home = tempHomeWithConfig({
      port: 7142,
      name: 'Work Mac',
      terminal: 'Terminal',
      receiveDir: newDir,
      devices: [
        {
          deviceId: 'pixel',
          deviceName: 'Pixel 8',
          form: 'phone',
          linkKey: 'k',
          pairedAt: '2026-01-01T00:00:00.000Z',
          lastSeenAt: new Date().toISOString(),
        },
      ],
    });
    try {
      let emitEvent!: (event: AgentEvent) => void;
      const host = new AgentHost(home, 'AuthDeck Agent', () => {}, undefined, {
        carryOverLegacyHome: () => null,
        log: () => {},
        startAgent: async (options: AgentOptions) => {
          emitEvent = options.onEvent!;
          return fakeRunningAgent({ transferPort: 47475, connected: ['pixel'] }).agent;
        },
      });
      await host.start();
      const savedPath = path.join(oldDir, 'scan.pdf');
      emitEvent({
        type: 'transfer.ended',
        transferId: 't-mid',
        deviceId: 'pixel',
        direction: 'upload',
        name: 'scan.pdf',
        outcome: 'done',
        savedPath,
        receiveDir: oldDir,
      });
      assert.deepEqual(host.savedFile('t-mid'), { path: savedPath, folder: oldDir });

      // When receiveDir is omitted, fall back to the current receiveDir from config.
      const fallbackPath = path.join(newDir, 'next.pdf');
      emitEvent({
        type: 'transfer.ended',
        transferId: 't-fallback',
        deviceId: 'pixel',
        direction: 'upload',
        name: 'next.pdf',
        outcome: 'done',
        savedPath: fallbackPath,
      });
      assert.deepEqual(host.savedFile('t-fallback'), { path: fallbackPath, folder: newDir });
      await host.stop();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('many files at once', () => {
  const { AgentHost } = loadAgentHost();
  const pixel = (deviceName: string) => ({ deviceId: 'pixel', deviceName, form: 'phone', linkKey: 'k', pairedAt: '2026-01-01T00:00:00.000Z', lastSeenAt: new Date().toISOString() });
  const config = (deviceName: string) => ({ port: 7142, name: 'Work Mac', terminal: 'Terminal', receiveDir: os.tmpdir(), devices: [pixel(deviceName)] });

  async function running(t: TestContext) {
    const home = tempHomeWithConfig(config('Pixel 8'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const told: string[] = [];
    let emitEvent!: (event: AgentEvent) => void;
    const host = new AgentHost(home, 'AuthDeck Agent', () => {}, (notice) => told.push((notice as { body: string }).body), {
      carryOverLegacyHome: () => null,
      log: () => {},
      startAgent: async (options: AgentOptions) => {
        emitEvent = options.onEvent!;
        return fakeRunningAgent({ connected: ['pixel'] }).agent;
      },
    });
    await host.start();
    const arrives = (n: number) => {
      const file = { transferId: `t${n}`, deviceId: 'pixel', direction: 'upload' as const, name: `${n}.jpg` };
      emitEvent({ type: 'transfer.progress', ...file, bytesDone: 1, bytesTotal: 2, bytesPerSecond: 1 });
      emitEvent({ type: 'transfer.ended', ...file, outcome: 'done', savedPath: path.join(os.tmpdir(), `${n}.jpg`), receiveDir: os.tmpdir() });
    };
    return { home, told, arrives, emitEvent };
  }

  it('the settings are not read from disk for each of them: the files come through this very thread', async (t) => {
    const { told, arrives } = await running(t);
    arrives(1);
    const reads = t.mock.method(fs, 'readFileSync');
    for (let n = 2; n <= 1000; n++) arrives(n);
    assert.equal(reads.mock.callCount(), 0);
    assert.equal(told.length, 1000);
    assert.equal(told.at(-1), 'Pixel 8 sent 1000.jpg');
  });

  it('a phone that comes back with another name is called by that', async (t) => {
    const { home, told, arrives, emitEvent } = await running(t);
    arrives(1);
    fs.writeFileSync(path.join(home, 'agent.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(home, 'agent.json'), 'utf8')), ...config('My phone') }));
    emitEvent({ type: 'device.connected', deviceId: 'pixel', deviceName: 'My phone' } as AgentEvent);
    arrives(2);
    assert.deepEqual(told, ['Pixel 8 sent 1.jpg', 'My phone sent 2.jpg']);
  });
});

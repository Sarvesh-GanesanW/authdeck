import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildSync } from 'esbuild';
import type { AgentOptions, RunningAgent } from '../../agent/src/agent.ts';
import type { AgentEvent } from '../../agent/src/events.ts';
import type { AgentHostDeps } from '../src/main/agentHost.ts';
import type { AgentStatus } from '../src/shared/state.ts';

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

function fakeRunningAgent(): { agent: RunningAgent; stops: () => number } {
  let stopCount = 0;
  const agent = {
    stop: async () => {
      stopCount++;
    },
    connectedDeviceIds: () => new Set<string>(),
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

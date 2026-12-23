// Startup ordering in EnvEngine and app.ts (startEnvEngine): an online computer or an open vault
// arriving while load() is still reading disk/SecureStore must not send an empty env.watch, put
// stored sets outside, or skip loading stored dataKeys.
import '../native';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'expo-secure-store') return { url: pathToFileURL(path.join(__dirname, '..', 'stubs', 'securestore.cjs')).href, format: 'commonjs', shortCircuit: true };
    if (specifier === 'expo-local-authentication') return { url: pathToFileURL(path.join(__dirname, '..', 'stubs', 'localauth.cjs')).href, format: 'commonjs', shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

/* eslint-disable @typescript-eslint/no-require-imports */
const { EnvEngine } = require('../../src/auth/env/engine') as typeof import('../../src/auth/env/engine');
const { startEnvEngine } = require('../../src/auth/env/app') as typeof import('../../src/auth/env/app');
const fakes = require('./fakes') as typeof import('./fakes');
/* eslint-enable @typescript-eslint/no-require-imports */

import type { EnvComputer, EnvHost } from '../../src/auth/env/host';
import type { EnvSnapshot } from '../../src/auth/envContract';
import type { EnvEventMessage } from '../../src/protocol';

const disposables: (() => void)[] = [];

afterEach(() => {
  disposables.splice(0).forEach((fn) => fn());
  fakes.disposeAll();
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Builds a persisted store with one owned set (and identity/prefs/dataKeys) ready for a restart. */
async function seededStore(seed: string) {
  const first = await fakes.rig({ seed });
  const setId = await fakes.createdSet(first, [{ name: 'API_KEY', value: 'sk_live_startup' }]);
  const fileText = first.agent.sets.get(setId)!.text;
  return { store: first.store, device: first.device, random: first.random, setId, fileText };
}

function pausedEngine(
  store: import('./fakes').MemoryStore,
  device: import('../../src/vault/crypto').DeviceKeys,
  random: import('../../src/vault/bytes').RandomBytes,
  fileText: string,
  setId: string,
) {
  const gate = deferred();
  const loadStarted = deferred();
  const loadedKeySets: string[] = [];
  const origLoadSets = store.loadSets.bind(store);
  const origLoadDataKeys = store.loadDataKeys.bind(store);
  store.loadSets = async () => {
    loadStarted.resolve();
    await gate.promise;
    return origLoadSets();
  };
  store.loadDataKeys = async (id: string) => {
    loadedKeySets.push(id);
    return origLoadDataKeys(id);
  };

  const agent = new fakes.FakeAgent();
  agent.put(setId, 'acme-api', fileText);
  const vault = new fakes.FakeVault(device);
  const host: EnvHost = {
    now: () => Date.now(),
    random,
    link: { request: (method, params) => agent.request(method, params) },
    store,
    vault,
    device: { label: 'Pixel 8', form: 'phone' },
  };
  const engine = new EnvEngine(host);
  disposables.push(() => engine.dispose());
  return { engine, agent, vault, gate, loadStarted, loadedKeySets };
}

describe('EnvEngine startup races', () => {
  it('computerChanged while load() is in flight waits for load() before watching or syncing', async () => {
    const { store, device, random, setId, fileText } = await seededStore('race-computer');
    const { engine, agent, gate, loadStarted } = pausedEngine(store, device, random, fileText, setId);

    const loading = engine.load();
    await loadStarted.promise;

    // Computer connects before load() resolves.
    const connecting = engine.computerChanged(fakes.COMPUTER);
    await fakes.settle();
    assert.deepEqual(
      agent.calls.filter((c) => c.method === 'env.watch'),
      [],
      'env.watch must not run before load() finishes',
    );

    gate.resolve();
    await Promise.all([loading, connecting]);

    const watches = agent.calls.filter((c) => c.method === 'env.watch').map((c) => c.params as { members: string[] });
    assert.ok(watches.length >= 1);
    for (const watch of watches) assert.deepEqual(watch.members, [device.deviceId], 'env.watch must include the loaded memberId');
    assert.equal(engine.snapshot().sets.find((s) => s.id === setId)?.role, 'owner');
  });

  it('vaultChanged while load() is in flight waits for load() and loads stored dataKeys', async () => {
    const { store, device, random, setId, fileText } = await seededStore('race-vault');
    const { engine, vault, gate, loadStarted, loadedKeySets } = pausedEngine(store, device, random, fileText, setId);

    const loading = engine.load();
    await loadStarted.promise;

    // Vault opens before load() finishes populating copies.
    vault.state = 'open';
    const opening = engine.vaultChanged();
    await fakes.settle();
    assert.deepEqual(loadedKeySets, [], 'openKeys must wait for load() before reading per-set dataKeys');

    gate.resolve();
    await Promise.all([loading, opening]);

    assert.deepEqual(loadedKeySets, [setId]);
    assert.equal(await engine.reveal(setId, 'API_KEY'), 'sk_live_startup');
  });

  it('vaultChanged recovers after StorageRefusal during load() and loads both copies and stored dataKeys', async () => {
    const { store, device, random, setId, fileText } = await seededStore('race-storage-refusal');
    const { StorageRefusal } = await import('../../src/platform/storageRefusal');
    const { engine, vault, gate, loadedKeySets } = pausedEngine(store, device, random, fileText, setId);
    const origLoadPrefs = store.loadPrefs.bind(store);
    let lockedStore = true;
    store.loadPrefs = async () => {
      if (lockedStore) throw new StorageRefusal('locked');
      return origLoadPrefs();
    };

    // Startup while locked hits StorageRefusal and stays unloaded cleanly.
    await engine.load();
    assert.deepEqual(loadedKeySets, []);

    // Unlocking opens the store: vaultChanged() reads stored copies and loads dataKeys.
    lockedStore = false;
    gate.resolve();
    vault.state = 'open';
    await engine.vaultChanged();
    assert.deepEqual(loadedKeySets, [setId]);
    assert.equal(await engine.reveal(setId, 'API_KEY'), 'sk_live_startup');
  });

  it('locking the vault mid-loadMissingDataKeys does not throw when openKeys resumes', async () => {
    const { store, device, random, setId, fileText } = await seededStore('race-lock-mid-open');
    const { engine, vault, gate } = pausedEngine(store, device, random, fileText, setId);

    // Open vault with copies loaded, then remove the in-memory dataKeys entry (simulating a copy
    // loaded after identity was already open) and pause loadDataKeys on the second vaultChanged.
    gate.resolve();
    await engine.load();
    vault.state = 'open';
    await engine.vaultChanged();

    (engine as unknown as { dataKeys: Map<string, Record<number, Uint8Array>> }).dataKeys.clear();
    const keyGate = deferred();
    const keyStarted = deferred();
    const origLoadDataKeys = store.loadDataKeys.bind(store);
    store.loadDataKeys = async (id: string) => {
      keyStarted.resolve();
      await keyGate.promise;
      return origLoadDataKeys(id);
    };

    const reopening = engine.vaultChanged();
    await keyStarted.promise;
    vault.state = 'locked';
    await engine.vaultChanged();
    keyGate.resolve();
    await assert.doesNotReject(reopening);
    assert.equal(engine.snapshot().status, 'locked');
  });
});

describe('app.ts startEnvEngine startup wiring', () => {
  function fakeStores() {
    let vaultState: { status: 'loading' | 'none' | 'locked' | 'open'; recovery: { savedAt: number | null } } = {
      status: 'locked',
      recovery: { savedAt: null },
    };
    const vaultListeners = new Set<(state: typeof vaultState) => void>();
    const liveListeners = new Set<() => void>();
    const eventListeners = new Set<(message: EnvEventMessage) => void>();
    let computer: EnvComputer | null = null;

    return {
      vault: {
        getState: () => vaultState,
        subscribe: (fn: (state: typeof vaultState) => void) => {
          vaultListeners.add(fn);
          return () => vaultListeners.delete(fn);
        },
        setStatus(status: typeof vaultState.status) {
          vaultState = { ...vaultState, status };
          vaultListeners.forEach((fn) => fn(vaultState));
        },
        listenerCount: () => vaultListeners.size,
      },
      live: {
        subscribe: (fn: () => void) => {
          liveListeners.add(fn);
          return () => liveListeners.delete(fn);
        },
        setComputer(next: EnvComputer | null) {
          computer = next;
          liveListeners.forEach((fn) => fn());
        },
        activeComputer: () => computer,
        listenerCount: () => liveListeners.size,
      },
      events: {
        onEvent: (fn: (message: EnvEventMessage) => void) => {
          eventListeners.add(fn);
          return () => eventListeners.delete(fn);
        },
        listenerCount: () => eventListeners.size,
      },
    };
  }

  it('defers store/event subscriptions until load() finishes, then opens keys and follows the online computer', async () => {
    const { store, device, random, setId, fileText } = await seededStore('app-race-both');
    const { engine, agent, vault: fakeVault, gate, loadStarted, loadedKeySets } = pausedEngine(store, device, random, fileText, setId);
    const stores = fakeStores();
    let published: EnvSnapshot | null = null;

    const stop = startEnvEngine({
      engine,
      publish: (snap) => (published = snap),
      onEvent: stores.events.onEvent,
      vault: stores.vault,
      live: stores.live,
      activeComputer: stores.live.activeComputer,
      report: (err) => {
        throw err;
      },
    });
    disposables.push(stop);
    await loadStarted.promise;

    // While load() is still running, no external listeners should be registered yet.
    assert.equal(stores.vault.listenerCount(), 0);
    assert.equal(stores.live.listenerCount(), 0);
    assert.equal(stores.events.listenerCount(), 0);

    // Both vault unlock and computer connection happen while load() is in flight.
    fakeVault.state = 'open';
    stores.vault.setStatus('open');
    stores.live.setComputer(fakes.COMPUTER);
    await fakes.settle();
    assert.equal(agent.calls.length, 0);
    assert.equal(loadedKeySets.length, 0);

    // Finish load(): listeners attach, vault opens stored keys, and followComputer syncs with memberId.
    gate.resolve();
    await fakes.settle();

    assert.equal(stores.vault.listenerCount(), 2);
    assert.equal(stores.live.listenerCount(), 1);
    assert.equal(stores.events.listenerCount(), 1);
    assert.deepEqual(loadedKeySets, [setId]);
    const watches = agent.calls.filter((c) => c.method === 'env.watch').map((c) => c.params as { members: string[] });
    assert.deepEqual(watches, [{ members: [device.deviceId] }]);
    assert.equal((published as EnvSnapshot | null)?.status, 'open');
    assert.equal((published as EnvSnapshot | null)?.sets.find((s) => s.id === setId)?.role, 'owner');
    assert.equal(await engine.reveal(setId, 'API_KEY'), 'sk_live_startup');

    stop();
    assert.equal(stores.vault.listenerCount(), 0);
    assert.equal(stores.live.listenerCount(), 0);
    assert.equal(stores.events.listenerCount(), 0);
  });

  it('disposing while load() is in flight does not attach listeners or sync when load() later resolves', async () => {
    const { store, device, random, setId, fileText } = await seededStore('app-race-dispose');
    const { engine, agent, vault: fakeVault, gate, loadStarted, loadedKeySets } = pausedEngine(store, device, random, fileText, setId);
    const stores = fakeStores();

    const stop = startEnvEngine({
      engine,
      publish: () => undefined,
      onEvent: stores.events.onEvent,
      vault: stores.vault,
      live: stores.live,
      activeComputer: stores.live.activeComputer,
      report: (err) => {
        throw err;
      },
    });
    await loadStarted.promise;

    fakeVault.state = 'open';
    stores.vault.setStatus('open');
    stores.live.setComputer(fakes.COMPUTER);
    stop();

    gate.resolve();
    await fakes.settle();

    assert.equal(stores.vault.listenerCount(), 0);
    assert.equal(stores.live.listenerCount(), 0);
    assert.equal(stores.events.listenerCount(), 0);
    assert.equal(agent.calls.length, 0);
    assert.equal(loadedKeySets.length, 0);
  });
});

// The computer deck with app lock on: its key store refuses everything but the link key until an
// unlock, so the env engine's first load is refused. It must load once the vault opens (and stay
// loaded through a relock and a later unlock), or a request for a set it holds fails as unknown.
import '../native';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { newEnvTransferKey } from '../../src/envcore';
import { StorageRefusal } from '../../src/platform/storageRefusal';
import { MemoryStore, ask, createdSet, disposeAll, releaseRequest, rig } from './fakes';

afterEach(disposeAll);

/** A store that refuses while `locked`, as the deck's bridge does with app lock on. */
class LockingStore extends MemoryStore {
  locked = false;
  private guard(): void {
    if (this.locked) throw new StorageRefusal('AuthDeck is locked on this computer. Unlock it, then try again.');
  }
  override async loadPrefs() {
    this.guard();
    return super.loadPrefs();
  }
  override async loadSets() {
    this.guard();
    return super.loadSets();
  }
}

describe('env sets after a locked start (computer deck)', () => {
  it('loads once the vault opens, and answers a request for a set made before', async () => {
    const store = new LockingStore();
    store.prefs = { ...store.prefs, personName: 'Maya Rao' };
    const first = await rig({ store, seed: 'deck' });
    const setId = await createdSet(first);
    first.engine.dispose();

    // Restart with the store locked: the load is refused, so the engine waits rather than failing.
    store.locked = true;
    const r = await rig({ store, seed: 'deck', device: first.device, open: false });
    assert.equal(r.engine.status(), 'loading');

    // The unlock opens the key store, then the vault.
    store.locked = false;
    r.vault.state = 'open';
    await r.engine.vaultChanged();
    assert.equal(r.engine.status(), 'open');
    assert.equal(r.engine.snapshot().sets.length, 1);

    // The computer locks (relock), then the person unlocks again.
    r.vault.state = 'locked';
    store.locked = true;
    await r.engine.vaultChanged();
    store.locked = false;
    r.vault.state = 'open';
    await r.engine.vaultChanged();

    const oneTime = newEnvTransferKey(r.random);
    const grant = newEnvTransferKey(r.random);
    r.agent.put(setId, 'acme-api', first.agent.sets.get(setId)!.text);
    ask(r, releaseRequest(r.agent, 'run-1', setId, { oneTime: oneTime.xPublic, grant: grant.xPublic }));
    await r.engine.answer('run-1', 'once');
    assert.equal(r.agent.answers.get('run-1')?.kind, 'release');
  });
});

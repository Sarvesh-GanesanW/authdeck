/**
 * The snapshot for the screens is made anew at every small change. What it says about an open vault is kept while
 * nothing it came from changed, is worked out again when something did, and goes with the vault when it locks.
 */
import './native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildHistory } from '../src/auth/engine/history';
import { vaultTitle } from '../src/lib/describe';
import { buildSnapshot, type SnapshotInput } from '../src/auth/engine/snapshot';
import { afterOwnEntry, buildAccountDelete, buildAccountPut, buildDeviceAdd, buildDeviceHello, buildDeviceRemove, newAccountId } from '../src/vault/build';
import { entryHash } from '../src/vault/entry';
import { openVault } from '../src/vault/open';
import { MemoryVault, device, seededRandom, totpRecord } from './helpers';

const random = seededRandom('snapshot-kept-tests');

/** Phone and Tablet removed each other at once; the Laptop stays and is asked about the account the Tablet deleted before it knew. */
function vaultWithCaught() {
  const vault = new MemoryVault(device(random), random);
  const [tablet, laptop] = [device(random), device(random)];
  for (const [who, name] of [[tablet, 'Tablet'], [laptop, 'Laptop']] as const) {
    vault.write(buildDeviceAdd(vault.state(), vault.founder, { device: who, role: 'admin', name, currentKey: vault.key, random, time: vault.now() }));
    vault.write(buildDeviceHello(vault.state(), who, vault.now()));
  }
  const github = newAccountId(random);
  vault.write(buildAccountPut(vault.state(), vault.founder, { account: github, record: totpRecord(), currentKey: vault.key, random, time: vault.now() }));
  const shared = vault.state();
  vault.write(buildDeviceRemove(shared, vault.founder, { device: tablet.deviceId, currentKey: vault.key, random, time: vault.now() }).entry);
  const del = buildAccountDelete(shared, tablet, { account: github, time: vault.now() });
  vault.write(del);
  vault.write(buildDeviceRemove(afterOwnEntry(shared, del), tablet, { device: vault.founder.deviceId, currentKey: vault.key, random, time: vault.now() }).entry);
  return { vault, laptop, del };
}

function inputFor(vault: MemoryVault, reader: Parameters<typeof openVault>[1]): SnapshotInput {
  const state = vault.state();
  return {
    loaded: true,
    prefs: { vaultId: vault.vaultId, deviceId: reader.deviceId, appLock: false, autoLockMs: 60_000, recoverySavedAt: null, location: null, folderPath: null },
    state,
    open: openVault(state, reader),
    thisDevice: reader.deviceId,
    folderRejections: [],
    readAt: 1,
    rollbackWarning: null,
    lockAt: null,
    computerName: 'Mac',
    computerOnline: true,
    heardAt: {},
    forked: new Set(),
    warnings: [],
    secretsPaused: false,
    removed: null,
    heldRemoval: false,
    logs: vault.copy(),
    handledCaught: new Set(),
  };
}

describe('what a snapshot says about an open vault', () => {
  it('is the same lists while nothing they came from changed', () => {
    const { vault, laptop } = vaultWithCaught();
    const input = inputFor(vault, laptop);
    const first = buildSnapshot(input);
    const next = buildSnapshot({ ...input, computerOnline: false, readAt: 2, lockAt: 5 });
    assert.equal(next.computerOnline, false);
    assert.ok(first.history.length > 0);
    assert.equal(next.history, first.history);
    assert.equal(first.caughtChanges.length, 1);
    assert.equal(next.caughtChanges, first.caughtChanges);
    assert.equal(next.voidedChanges, first.voidedChanges);
  });

  it('asks again once a caught change was dealt with, and the history stays', () => {
    const { vault, laptop, del } = vaultWithCaught();
    const input = inputFor(vault, laptop);
    const first = buildSnapshot(input);
    const dealt = buildSnapshot({ ...input, handledCaught: new Set([entryHash(del)]) });
    assert.deepEqual(first.caughtChanges.map((c) => [c.text, c.canReapply]), [['Delete GitHub (ada@example.com)', true]]);
    assert.deepEqual(dealt.caughtChanges, []);
    assert.equal(dealt.history, first.history);
  });

  it('names a new change, and a line the folder should not hold with the time it was read', () => {
    const vault = new MemoryVault(device(random), random);
    const first = buildSnapshot(inputFor(vault, vault.founder));
    vault.write(buildAccountPut(vault.state(), vault.founder, { account: newAccountId(random), record: totpRecord(), currentKey: vault.key, random, time: vault.now() }));
    const input = inputFor(vault, vault.founder);
    assert.deepEqual([first.history.map((h) => h.text), buildSnapshot(input).history.map((h) => h.text)], [['Created the vault'], ['Added GitHub', 'Created the vault']]);
    const rejected = { ...input, folderRejections: [{ deviceId: vault.founder.deviceId, seq: 7, reason: 'the line is not valid JSON' }] };
    const times = [3_000_000, 4_000_000].map((readAt) => buildSnapshot({ ...rejected, readAt }).history[0]!);
    assert.deepEqual(times.map((h) => [h.status, h.time]), [['rejected', 3_000_000], ['rejected', 4_000_000]]);
  });

  it('tells the same history when the open vault has the records in hand and when each is opened anew', () => {
    const vault = new MemoryVault(device(random), random);
    const put = (account: string, record = totpRecord()) => vault.write(buildAccountPut(vault.state(), vault.founder, { account, record, currentKey: vault.key, random, time: vault.now() }));
    const [mail, vpn] = [newAccountId(random), newAccountId(random)];
    put(mail, totpRecord({ issuer: 'Mail' }));
    put(mail, totpRecord({ issuer: 'Post' }));
    put(vpn, totpRecord({ issuer: 'VPN', type: 'hotp', counter: 5 }));
    // Another device wrote an older counter later: the vault shows the higher one, the history what was written.
    put(vpn, totpRecord({ issuer: 'VPN', type: 'hotp', counter: 3 }));
    const input = inputFor(vault, vault.founder);
    const open = input.open!;
    assert.equal(open.accounts[vpn]!.record.counter, 5);
    const alone = buildHistory({ state: input.state!, keys: open.keys, deviceNames: open.deviceNames, folderRejections: [], unreadable: open.rejected, readAt: 1 });
    assert.deepEqual(buildSnapshot(input).history, alone);
    assert.deepEqual(alone.map((h) => h.text), ['Changed VPN', 'Added VPN', 'Renamed Mail to Post', 'Added Mail', 'Created the vault']);
  });

  it('is gone from the snapshot of a locked vault', () => {
    const { vault, laptop } = vaultWithCaught();
    const input = inputFor(vault, laptop);
    buildSnapshot(input);
    const locked = buildSnapshot({ ...input, open: null });
    assert.deepEqual([locked.status, locked.accounts, locked.devices, locked.history, locked.caughtChanges, locked.voidedChanges], ['locked', [], [], [], [], []]);
    // Its name is gone as well. The settings still say what the row is about.
    assert.equal(vaultTitle(locked.name), 'Vault');
    assert.equal(vaultTitle(buildSnapshot(input).name), 'Home');
  });
});

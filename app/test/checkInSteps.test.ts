// The vault's signatures are checked one line at a time when the app starts (engine/checkInSteps.ts), so that a
// slow phone can still answer a finger. It must save the replay all of that work and change nothing it finds.
import './native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkInSteps } from '../src/auth/engine/checkInSteps';
import { buildAccountPut, buildDeviceAdd, buildDeviceHello, newAccountId } from '../src/vault/build';
import { VerifyCache, type VaultLogs } from '../src/vault/chain';
import { replayVault } from '../src/vault/replay';
import { MemoryVault, device, seededRandom, totpRecord } from './helpers';

const random = seededRandom('check-in-steps');
const founder = device(random);
const second = device(random);

function vaultOfTwo(): MemoryVault {
  const vault = new MemoryVault(founder, random);
  const put = (by: typeof founder) => vault.write(buildAccountPut(vault.state(), by, { account: newAccountId(random), record: totpRecord(), currentKey: vault.key, random, time: vault.now() }));
  put(founder);
  put(founder);
  vault.write(buildDeviceAdd(vault.state(), founder, { device: second, name: 'Tablet', role: 'admin', currentKey: vault.key, random, time: vault.now() }));
  vault.write(buildDeviceHello(vault.state(), second, vault.now()));
  put(second);
  put(founder);
  return vault;
}

const linesIn = (logs: VaultLogs) => Object.values(logs).reduce((n, lines) => n + lines.length, 0);

describe('checking a vault in steps', () => {
  it('leaves the replay nothing to check, for every device, and changes nothing it finds', async () => {
    const vault = vaultOfTwo();
    const logs = vault.copy();
    const cache = new VerifyCache();
    let pauses = 0;
    await checkInSteps(vault.vaultId, logs, cache, async () => void pauses++);
    assert.equal(cache.signatureChecks, linesIn(logs));
    assert.equal(pauses, linesIn(logs), 'one pause after each line');
    const state = replayVault(vault.vaultId, logs, { cache });
    assert.equal(cache.signatureChecks, linesIn(logs), 'the replay checked a line again');
    assert.deepEqual(state, replayVault(vault.vaultId, logs));
  });

  it('checks one line between two pauses', async () => {
    const vault = vaultOfTwo();
    const cache = new VerifyCache();
    const steps: number[] = [];
    await checkInSteps(vault.vaultId, vault.copy(), cache, async () => void steps.push(cache.signatureChecks));
    assert.deepEqual(steps, steps.map((_, i) => i + 1));
  });

  it('stops at a line that was not signed, and the replay refuses that line all the same', async () => {
    const vault = vaultOfTwo();
    const logs = vault.copy();
    const lines = [...logs[founder.deviceId]!];
    const forged = JSON.parse(lines[2]!) as { time: number };
    lines[2] = JSON.stringify({ ...forged, time: forged.time + 1 });
    const bad = { ...logs, [founder.deviceId]: lines };
    const cache = new VerifyCache();
    await checkInSteps(vault.vaultId, bad, cache, async () => undefined);
    const state = replayVault(vault.vaultId, bad, { cache });
    assert.deepEqual(state, replayVault(vault.vaultId, bad));
    assert.ok(state.rejected.some((r) => r.deviceId === founder.deviceId && r.seq === 2));
  });

  it('does nothing with logs that no vault begins', async () => {
    const vault = vaultOfTwo();
    const cache = new VerifyCache();
    await checkInSteps('another-vault', vault.copy(), cache, async () => assert.fail('it paused'));
    await checkInSteps(vault.vaultId, {}, cache, async () => assert.fail('it paused'));
    assert.equal(cache.signatureChecks, 0);
  });
});

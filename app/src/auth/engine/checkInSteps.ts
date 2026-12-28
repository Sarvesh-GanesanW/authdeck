/**
 * Every line of a vault is signed, and all of them are checked when the app starts. One check takes a slow phone
 * about a tenth of a second, so with forty accounts nothing answered a finger for four seconds. Here the same
 * checks are made one line at a time, and in between everything else has its turn.
 *
 * Nothing is decided here. What verifyChain finds stays in `cache`, which gives it back only for the same line,
 * key and role, so the replay that follows comes to what it would have come to without this. What is left out
 * here, the replay checks itself.
 */
import { fromBase64Url } from '../../vault/bytes';
import { claimedRole, findFounder, type KnownIdentity, type VaultLogs, type VerifiedEntry, type VerifyCache, verifyChain } from '../../vault/chain';
import { deviceIdFor } from '../../vault/crypto';

/** Checks `logs` line by line. `pause` is awaited after each one and lets go when the next may follow. */
export async function checkInSteps(vaultId: string, logs: VaultLogs, cache: VerifyCache, pause: () => Promise<void>): Promise<void> {
  const founder = findFounder(vaultId, logs);
  if (!founder) return;
  const known = new Set([founder.deviceId]);
  // Whoever an entry brings in has a log too, and joins the end of the line.
  const queue: KnownIdentity[] = [founder];
  for (const identity of queue) {
    const lines = logs[identity.deviceId]!;
    let chain: VerifiedEntry[] = [];
    for (let to = 1; to <= lines.length; to++) {
      const read = verifyChain(vaultId, identity, lines.slice(0, to), cache);
      chain = read.chain;
      if (read.rejection) break;
      await pause();
    }
    for (const { entry } of chain) {
      const next = broughtIn(entry.body.ed, logs);
      if (!next || known.has(next.deviceId)) continue;
      known.add(next.deviceId);
      queue.push(next);
    }
  }
}

/** Whose key this is, when there is a log of theirs. */
function broughtIn(key: unknown, logs: VaultLogs): KnownIdentity | null {
  if (typeof key !== 'string') return null;
  try {
    const ed = fromBase64Url(key);
    const deviceId = deviceIdFor(ed);
    const lines = Object.hasOwn(logs, deviceId) ? logs[deviceId]! : [];
    return lines.length > 0 ? { deviceId, ed, role: claimedRole(lines[0]) } : null;
  } catch {
    return null;
  }
}

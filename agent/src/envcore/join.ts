/**
 * Joining a set.
 *
 * Own devices: the vault's check-code approval (vault/approval.ts), relayed by the computer both
 * are paired with. Request, challenge and reveal are vault/approval's createJoinRequest,
 * createJoinChallenge (vaultId = set id, vaultName = set name), createJoinReveal and
 * revealMatchesCommit, unchanged. Only the code differs: envCheckCode hashes the same transcript
 * under ENV_CHECK_DOMAIN instead of "authdeck/check/v2", so an env join's code never equals a
 * vault join's for the same messages.
 *
 * Teammates: a signed request file in the repo (EnvJoinRequestFile), approved after comparing six
 * key words: SHA-256(ENV_KEY_WORDS_DOMAIN ‖ lengthPrefixed(ed, x)), its first 66 bits read as six
 * 11-bit big-endian indices into the BIP-39 English list.
 */
import { JOIN_NONCE_BYTES, readJoinChallenge, revealMatchesCommit, type JoinChallenge, type JoinRequest, type JoinReveal } from '../vault/approval';
import { fromBase64Url, lengthPrefixed, toBase64Url, utf8Encode } from '../vault/bytes';
import { KEY_BYTES, sha256Bytes, sign, type DeviceKeys } from '../vault/crypto';
import { isId } from '../vault/entry';
import { cleanEnvLabel, openEnvDataKey } from './keys';
import { envJoinRequestSignedBytes } from './signing';
import { ENV_FORMAT, type EnvJoinRequestFile, type EnvSetFile, type EnvSetId } from './types';

export { ENV_JOIN_REQUEST_MAX_BYTES, ENV_KEY_WORDS_DOMAIN, envJoinRequestPath, envKeyWords, readEnvJoinRequest, writeEnvJoinRequest, type EnvJoinRequestRead } from './joinRequest';

/** The env join's check-code domain (the vault's is "authdeck/check/v2"). */
export const ENV_CHECK_DOMAIN = 'authdeck/env-check/v1';
const CODE_DIGITS = 6;

function key32(text: string, what: string): Uint8Array {
  const bytes = fromBase64Url(text, what);
  if (bytes.length !== KEY_BYTES) throw new Error(`${what} has the wrong length.`);
  return bytes;
}

function nonce16(text: string, what: string): Uint8Array {
  const bytes = fromBase64Url(text, what);
  if (bytes.length !== JOIN_NONCE_BYTES) throw new Error(`${what} has the wrong length.`);
  return bytes;
}

/**
 * The six digits both screens show in an own-device env join: vault/approval's checkCode
 * transcript (both devices' keys and names, the set id and name, both nonces, length-prefixed)
 * under ENV_CHECK_DOMAIN. Throws (plain Error) for malformed keys or nonces.
 */
export function envCheckCode(request: JoinRequest, challenge: JoinChallenge, newDeviceNonce: Uint8Array): string {
  if (newDeviceNonce.length !== JOIN_NONCE_BYTES) throw new Error("The new device's nonce has the wrong length.");
  // The transcript of vault/approval checkCode, field for field; only the domain differs.
  const transcript = lengthPrefixed(
    key32(request.ed, 'The signing key'),
    key32(request.x, 'The sealing key'),
    utf8Encode(request.name),
    key32(challenge.ed, 'The approver key'),
    key32(challenge.x, 'The approver sealing key'),
    utf8Encode(challenge.vault),
    utf8Encode(challenge.vaultName),
    utf8Encode(challenge.name),
    nonce16(challenge.nonce, 'The challenge'),
    newDeviceNonce,
  );
  const digest = sha256Bytes(utf8Encode(ENV_CHECK_DOMAIN), transcript);
  const value = ((digest[0]! << 24) >>> 0) + (digest[1]! << 16) + (digest[2]! << 8) + digest[3]!;
  return String(value % 10 ** CODE_DIGITS).padStart(CODE_DIGITS, '0');
}

/** The new device's code: checks the challenge (vault/approval readJoinChallenge), then envCheckCode. */
export function envNewDeviceCheckCode(request: JoinRequest, nonce: Uint8Array, challenge: JoinChallenge): string {
  readJoinChallenge(challenge);
  return envCheckCode(request, challenge, nonce);
}

/** The owner's code. Throws when the reveal doesn't match the commitment: never show a code then. */
export function envApproverCheckCode(request: JoinRequest, challenge: JoinChallenge, reveal: JoinReveal): string {
  if (!revealMatchesCommit(request, reveal)) throw new Error('The new device revealed a different number than it committed to. Cancel and start again.');
  return envCheckCode(request, challenge, nonce16(reveal.nonce, 'The revealed nonce'));
}

/** The new device's verdict once the owner says it finished. */
export type EnvJoinedCheck = { status: 'ok'; dataKey: Uint8Array } | { status: 'not-yet' } | { status: 'intercepted'; reason: string };

/**
 * The new device's check of the set after an own-device join: the file is the set in the
 * challenge (id), signed by the device it compared codes with (the owner, whose ed and x match the
 * challenge), and lists this device with its own ed and x and a wrap that opens. `not-yet` when
 * the device isn't listed yet. Call on a file verifyEnvFile accepted.
 */
export function checkEnvJoined(file: EnvSetFile, device: DeviceKeys, challenge: JoinChallenge): EnvJoinedCheck {
  const { header } = file;
  if (header.set !== challenge.vault) return { status: 'intercepted', reason: 'the file is not the set the other device offered' };
  const member = header.members.find((candidate) => candidate.id === device.deviceId);
  if (!member) return { status: 'not-yet' };
  if (member.ed !== toBase64Url(device.edPublic) || member.x !== toBase64Url(device.xPublic)) {
    return { status: 'intercepted', reason: 'the set lists this device with keys it did not send' };
  }
  const owner = header.members.find((candidate) => candidate.role === 'owner')!;
  if (owner.ed !== challenge.ed || owner.x !== challenge.x || header.signer !== owner.id) {
    return { status: 'intercepted', reason: 'this device was added by a device other than the one it compared codes with' };
  }
  if (header.name !== challenge.vaultName) return { status: 'intercepted', reason: "the set's name is not the one the other device showed" };
  try {
    return { status: 'ok', dataKey: openEnvDataKey(header, device) };
  } catch {
    return { status: 'intercepted', reason: 'the key given to this device does not open the set' };
  }
}

/**
 * A teammate's device makes and signs its request (protocol answer `join-keys`). The label is
 * cleaned with cleanJoinName; throws (plain Error) when nothing is left of it.
 */
export function createEnvJoinRequest(input: { set: EnvSetId; device: DeviceKeys; label: string; form: 'phone' | 'tablet' | null; time: number }): EnvJoinRequestFile {
  if (!isId(input.set)) throw new Error('The set id is malformed.');
  const unsigned: Omit<EnvJoinRequestFile, 'sig'> = {
    format: ENV_FORMAT,
    set: input.set,
    member: input.device.deviceId,
    label: cleanEnvLabel(input.label),
    form: input.form,
    ed: toBase64Url(input.device.edPublic),
    x: toBase64Url(input.device.xPublic),
    time: input.time,
  };
  return { ...unsigned, sig: toBase64Url(sign(envJoinRequestSignedBytes(unsigned), input.device.edSecret)) };
}

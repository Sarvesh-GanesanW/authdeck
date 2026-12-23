/**
 * A teammate's join request as a file: its text, its checks and its six key words. Apart from join.ts,
 * so a reader that only checks (a Groundwork that carries a set) needs nothing that opens values.
 */
import { wordlist as english } from '@scure/bip39/wordlists/english.js';
import { fromBase64Url, lengthPrefixed, utf8Encode } from '../vault/bytes';
import { canonicalJson } from '../vault/canonical';
import { deviceIdFor, isUsableEd25519Key, isUsableSealingKey, KEY_BYTES, sha256Bytes, verifySignature } from '../vault/crypto';
import { isId } from '../vault/entry';
import { cleanJoinName } from '../vault/joinName';
import { envJoinRequestSignedBytes } from './signing';
import { ENV_FORMAT, ENV_KEY_WORD_COUNT, ENV_REQUESTS_FOLDER, type EnvJoinRequestFile, type EnvMemberId, type EnvSetId } from './types';

/** The key words' domain (the vault's three-word keyWords use "authdeck/keywords/v1"). */
export const ENV_KEY_WORDS_DOMAIN = 'authdeck/env-keywords/v1';
/** Bytes a request file may take: a few hundred in practice, so this only stops a planted giant. */
export const ENV_JOIN_REQUEST_MAX_BYTES = 4096;
const BITS_PER_WORD = 11;
const WORD_MASK = 0x7ff;
const SIGNATURE_BYTES = 64;
const REQUEST_FIELDS = ['ed', 'form', 'format', 'label', 'member', 'set', 'sig', 'time', 'x'];

/** A device to put in the member list: its public keys and how it is shown. */
export interface EnvNewMember {
  edPublic: Uint8Array;
  xPublic: Uint8Array;
  /** Cleaned with vault/approval cleanJoinName; ENV_LIMITS.memberLabelLength characters at most. */
  label: string;
  form: 'phone' | 'tablet' | null;
}

/** The six words a teammate reads out: from their device's Ed25519 and sealing public keys (66 bits). */
export function envKeyWords(edPublic: Uint8Array, xPublic: Uint8Array): string[] {
  const digest = sha256Bytes(utf8Encode(ENV_KEY_WORDS_DOMAIN), lengthPrefixed(edPublic, xPublic));
  const words: string[] = [];
  for (let i = 0; i < ENV_KEY_WORD_COUNT; i++) {
    const bitOffset = i * BITS_PER_WORD;
    const byte = bitOffset >> 3;
    const window = (digest[byte]! << 16) | (digest[byte + 1]! << 8) | digest[byte + 2]!;
    words.push(english[(window >> (24 - BITS_PER_WORD - (bitOffset & 7))) & WORD_MASK]!);
  }
  return words;
}

/** Where a request file goes: `.authdeck/requests/<member id>.json`. */
export function envJoinRequestPath(member: EnvMemberId): string {
  if (!isId(member)) throw new Error('A member id is 16 bytes in base64url.');
  return `${ENV_REQUESTS_FOLDER}/${member}.json`;
}

/** The request file's text: canonical JSON (vault/canonical) and "\n". */
export function writeEnvJoinRequest(request: EnvJoinRequestFile): string {
  return `${canonicalJson(request)}\n`;
}

export type EnvJoinRequestRead =
  | { ok: true; request: EnvJoinRequestFile; member: EnvNewMember; keyWords: string[] }
  | { ok: false; reason: string };

/**
 * Parses and checks a request file from the repo: canonical JSON within a size cap, ENV_FORMAT
 * (newer is refused), the expected set id, `member` = deviceIdFor(ed), usable keys, a cleaned
 * non-empty label, a valid signature by `ed`, and, given `path`, that the file name is
 * envJoinRequestPath(member). `reason` is a short phrase for the owner's screen. Never throws.
 */
export function readEnvJoinRequest(text: string, expected: { set: EnvSetId; path?: string }): EnvJoinRequestRead {
  try {
    const request = joinRequestFrom(text, expected.set);
    if (expected.path !== undefined && expected.path !== envJoinRequestPath(request.member)) return { ok: false, reason: "the file's name doesn't match the device in it" };
    const edPublic = fromBase64Url(request.ed);
    const xPublic = fromBase64Url(request.x);
    return { ok: true, request, member: { edPublic, xPublic, label: request.label, form: request.form }, keyWords: envKeyWords(edPublic, xPublic) };
  } catch (err) {
    if (err instanceof JoinRequestRefused) return { ok: false, reason: err.message };
    throw err;
  }
}

class JoinRequestRefused extends Error {}

function refuseRequest(reason: string): never {
  throw new JoinRequestRefused(reason);
}

function requestKey(value: unknown, what: string, usable: (bytes: Uint8Array) => boolean): Uint8Array {
  let bytes: Uint8Array | null = null;
  try {
    if (typeof value === 'string') bytes = fromBase64Url(value);
  } catch {
    bytes = null;
  }
  if (!bytes || bytes.length !== KEY_BYTES || !usable(bytes)) refuseRequest(`its ${what} isn't a usable key`);
  return bytes;
}

/** The request in `text`, every field checked, or JoinRequestRefused with a short reason. */
function joinRequestFrom(text: string, set: EnvSetId): EnvJoinRequestFile {
  if (utf8Encode(text).length > ENV_JOIN_REQUEST_MAX_BYTES) refuseRequest('the file is too large');
  // Requests aren't covered by the eol=lf rule, so a Windows checkout may end lines in \r\n.
  const body = text.replace(/\s+$/, '');
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    refuseRequest("the file isn't JSON");
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) refuseRequest("the file isn't a join request");
  const fields = value as Record<string, unknown>;
  if (typeof fields.format === 'number' && fields.format > ENV_FORMAT) refuseRequest('it was made by a newer AuthDeck');
  if (Object.keys(fields).sort().join() !== REQUEST_FIELDS.join() || fields.format !== ENV_FORMAT) refuseRequest("the file isn't a join request");
  if (canonicalJson(value) !== body) refuseRequest("the file isn't written the way AuthDeck writes it");
  if (fields.set !== set) refuseRequest('it asks to join another set');
  const edPublic = requestKey(fields.ed, 'signing key', isUsableEd25519Key);
  requestKey(fields.x, 'sealing key', isUsableSealingKey);
  if (fields.member !== deviceIdFor(edPublic)) refuseRequest("its device id doesn't match its key");
  const { label, form, time, sig } = fields;
  if (typeof label !== 'string' || label === '' || cleanJoinName(label) !== label) refuseRequest('its name has characters that are not allowed');
  if (form !== 'phone' && form !== 'tablet' && form !== null) refuseRequest('its device kind is unknown');
  if (typeof time !== 'number' || !Number.isSafeInteger(time) || time < 0) refuseRequest('its time is malformed');
  const request = value as EnvJoinRequestFile;
  let signature: Uint8Array | null = null;
  try {
    if (typeof sig === 'string') signature = fromBase64Url(sig);
  } catch {
    signature = null;
  }
  if (!signature || signature.length !== SIGNATURE_BYTES || !verifySignature(signature, envJoinRequestSignedBytes(request), edPublic)) {
    refuseRequest("it isn't signed by the device it names");
  }
  return request;
}

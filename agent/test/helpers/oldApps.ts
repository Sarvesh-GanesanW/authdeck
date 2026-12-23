/**
 * How the apps before 0.6 read this agent: their own rules (app/src/net/messages.ts of 0.4.3 and
 * 0.5.0), written out here so that a change of today's rules cannot soften them. Such an app shows
 * a damaged answer as a failure and ends the session at a damaged event.
 */
import assert from 'node:assert/strict';
import type { LinkedDevice } from './link';

export type OldVersion = '0.4.3' | '0.5.0';
export const OLD_VERSIONS: readonly OldVersion[] = ['0.4.3', '0.5.0'];

type Fields = Record<string, any>;
const is = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (max: number) => (v: unknown) => typeof v === 'string' && v.length <= max;
const orNone = (check: (v: unknown) => boolean) => (v: unknown) => v === undefined || check(v);
const orNull = (check: (v: unknown) => boolean) => (v: unknown) => v === null || check(v);
const list = (max: number, check: (v: any) => boolean) => (v: unknown) => Array.isArray(v) && v.length <= max && v.every(check);
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const token = text(256);
const label = text(1024);
const file = text(1024 * 1024);
const folder = text(4096);

const app = (v: unknown) => is(v) && text(256)(v.id) && text(128)(v.name) && orNone(text(1024))(v.detail) && typeof v.hasIcon === 'boolean';
const entry = (v: unknown) => is(v) && text(1024)(v.name) && folder(v.path) && ['dir', 'file'].includes(v.kind);
const focus = (v: unknown) => is(v) && typeof v.supported === 'boolean' && orNull(text(256))(v.appId) && text(128)(v.name);
const envSet = (v: unknown) =>
  is(v) && [v.setId, v.fileHash].every(token) && label(v.name) && [v.path, v.repoRoot].every(folder) && orNull(label)(v.remote) && [v.rev, v.epoch, v.variables, v.members, v.joinRequests].every(count) &&
  orNull(token)(v.headCommit) && typeof v.uncommitted === 'boolean' && orNull(is)(v.problem) && orNull(count)(v.lastReleaseAt);
const commit = (v: unknown) => is(v) && token(v.commit) && count(v.time) && label(v.author) && label(v.subject) && orNull(file)(v.file);
const endpoint = (v: Fields) => count(v.port) && /^[0-9a-f]{64}$/.test(v.spkiSha256);

const ANSWERS: Record<string, (r: Fields) => boolean> = {
  ping: (r) => number(r.time),
  'apps.list': (r) => list(2000, app)(r.apps),
  'apps.icons': (r) => is(r.icons) && Object.values(r.icons).every(orNull((v) => is(v) && v.mime === 'image/png' && typeof v.data === 'string')),
  'fs.list': (r) => folder(r.path) && folder(r.home) && orNull(folder)(r.parent) && list(10_000, entry)(r.entries) && list(64, entry)(r.roots) && ['/', '\\'].includes(r.sep),
  'focus.get': focus,
  run: (r) => number(r.durationMs) && orNone(number)(r.exitCode) && orNone(text(8192))(r.output) && orNone(text(1000))(r.note),
  'vault.list': (r) => Array.isArray(r.vaults) && orNull(folder)(r.teamFolder),
  'env.watch': (r) => list(64, is)(r.requests) && list(64, is)(r.grants),
  'env.sets.list': (r) => list(1000, envSet)(r.sets),
  'env.file.read': (r) => file(r.file) && token(r.fileHash) && list(1024 * 1024, orNull(token))(r.commits) && list(64, (v) => is(v) && folder(v.path) && text(8192)(v.text) && orNull(token)(v.commit))(r.requests),
  'env.file.write': (r) => token(r.fileHash),
  'env.history.read': (r) => list(64, commit)(r.commits) && typeof r.more === 'boolean',
};
/** File transfer came with 0.5.0. */
const FILE_ANSWERS: typeof ANSWERS = {
  'file.offer': (r) => endpoint(r) && /^[0-9a-f]{32}$/.test(r.transferId) && /^ft1_[A-Za-z0-9_-]{16,128}$/.test(r.token) && text(255)(r.name) && count(r.size) && count(r.chunkSize),
  'file.cancel': endpoint,
};
const EVENTS: Record<string, (d: unknown) => boolean> = {
  focus,
  'apps.changed': is,
  'vault.changed': (d) => is(d) && typeof d.vaultId === 'string',
  'env.sets.changed': (d) => is(d) && orNull(token)(d.setId),
  'env.grants.changed': (d) => is(d) && list(64, is)(d.grants),
  'file.offered': (d) => is(d) && /^[0-9a-f]{32}$/.test(d.offerId) && text(255)(d.name) && count(d.size),
};

/** The answer, once an app of that version would have taken it. */
export function readByOldApp(version: OldVersion, method: string, result: unknown): any {
  const check = ANSWERS[method] ?? (version === '0.5.0' ? FILE_ANSWERS[method] : undefined);
  assert.ok(check, `an app of ${version} does not call ${method}`);
  assert.ok(is(result) && check(result), `an app of ${version} takes this for damaged: ${method} ${JSON.stringify(result).slice(0, 500)}`);
  return result;
}

export async function askAsOldApp(version: OldVersion, session: LinkedDevice, method: string, params: object): Promise<any> {
  const reply = await session.request(method, params);
  assert.equal(reply.ok, true, `${method}: ${reply.error?.message}`);
  return readByOldApp(version, method, reply.result);
}

/** Every event the session got is one that version knows and can read, and no other was sent to it. */
export function checkOldEvents(version: OldVersion, session: LinkedDevice): void {
  for (const { event, data } of session.events) {
    assert.ok(Object.hasOwn(EVENTS, event) && (version === '0.5.0' || !event.startsWith('file.')), `an app of ${version} got the event ${event}`);
    assert.ok(EVENTS[event]!(data), `an app of ${version} ends the session over ${event} ${JSON.stringify(data)}`);
  }
}

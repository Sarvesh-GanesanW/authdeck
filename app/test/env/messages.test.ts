// Env messages on the link (net/messages.ts): every env event and result the phone receives is
// shape-checked, env events stay apart from the 0.3 events, and only the env feature is read
// from an agent's info.
import '../native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { agentFeatures, isEnvComputerRequest, isEnvFileProblem, isMethodResult, readSessionMessage } from '../../src/net/messages';
import type { EnvFileProblem } from '../../src/envcore/types';
import type { EnvSetSummary } from '../../src/protocol';
import { FakeAgent, createRequest } from './fakes';

const event = (name: string, data: unknown) => readSessionMessage(JSON.stringify({ event: name, data }));

describe('env messages', () => {
  it('a well-formed env event is read as an env event, apart from the 0.3 events', () => {
    const request = createRequest(new FakeAgent(), 'c1', [{ name: 'A', value: '1' }]);
    assert.equal(event('env.request', { request }).kind, 'env-event');
    assert.equal(event('env.request.closed', { requestId: 'c1', reason: 'expired' }).kind, 'env-event');
    assert.equal(event('vault.changed', { vaultId: 'x' }).kind, 'event');
  });

  it('a damaged env event ends the session as malformed', () => {
    assert.equal(event('env.request', { request: { kind: 'run' } }).kind, 'malformed');
    assert.equal(event('env.request.closed', { requestId: 'c1', reason: 'whatever' }).kind, 'malformed');
    assert.equal(event('env.grants.changed', { grants: [{ grantId: 1 }] }).kind, 'malformed');
    const request = createRequest(new FakeAgent(), 'c1', [{ name: 'A', value: 'x'.repeat(40_000) }]);
    assert.equal(isEnvComputerRequest(request), false);
  });

  it('an unknown event from a newer agent is still dropped', () => {
    assert.equal(event('env.something-new', {}).kind, 'unknown-event');
  });

  it('env results are checked per method', () => {
    assert.equal(isMethodResult('env.watch', { requests: [], grants: [] }), true);
    assert.equal(isMethodResult('env.watch', { requests: [{}], grants: [] }), false);
    assert.equal(isMethodResult('env.file.read', { file: 'x', fileHash: 'h', commits: [null, 'abc'], requests: [] }), true);
    assert.equal(isMethodResult('env.file.read', { file: 5, fileHash: 'h', commits: [], requests: [] }), false);
    assert.equal(isMethodResult('env.file.write', {}), false);
    assert.equal(isMethodResult('env.history.read', { commits: [{ commit: 'c', time: 1, author: 'a', subject: 's', file: null }], more: false }), true);
    assert.equal(isMethodResult('ping', { time: 1 }), true);
  });

  it('accepts every EnvFileProblem kind including authority-fork and rejects malformed ones', () => {
    const valid: EnvFileProblem[] = [
      { kind: 'unreadable', line: 1, detail: 'bad line' },
      { kind: 'conflict-markers', line: 3 },
      { kind: 'newer-format', format: 2 },
      { kind: 'too-large', limit: 'file' },
      { kind: 'too-large', limit: 'value', name: 'API_KEY' },
      { kind: 'bad-name', line: 4, name: '1BAD' },
      { kind: 'duplicate-name', line: 5, name: 'API_KEY' },
      { kind: 'header-unsigned' },
      { kind: 'header-chain', rev: 2 },
      { kind: 'older-header', seen: 3, found: 2 },
      { kind: 'authority-fork', change: 1, ours: 'recovery', theirs: 'takeover' },
      { kind: 'authority-fork', change: 2, ours: 'takeover', theirs: 'recovery' },
      { kind: 'authority-fork', change: 3, ours: 'takeover', theirs: 'takeover' },
      { kind: 'authority-fork', change: 4, ours: 'recovery', theirs: 'recovery' },
      { kind: 'unsigned-line', line: 7, name: 'API_KEY' },
      { kind: 'not-a-member', line: 8, name: 'API_KEY', author: 'dev1' },
      { kind: 'older-value', line: 9, name: 'API_KEY', seen: 4, found: 3 },
      { kind: 'wrong-epoch', line: 10, name: 'API_KEY', epoch: 1, current: 2 },
    ];
    for (const problem of valid) assert.equal(isEnvFileProblem(problem), true, JSON.stringify(problem));

    const invalid: unknown[] = [
      { kind: 'authority-fork', change: 0, ours: 'recovery', theirs: 'takeover' },
      { kind: 'authority-fork', change: -1, ours: 'recovery', theirs: 'takeover' },
      { kind: 'authority-fork', change: 1.5, ours: 'recovery', theirs: 'takeover' },
      { kind: 'authority-fork', change: '1', ours: 'recovery', theirs: 'takeover' },
      { kind: 'authority-fork', change: 1, ours: 'other', theirs: 'takeover' },
      { kind: 'authority-fork', change: 1, ours: 'recovery', theirs: 'other' },
      { kind: 'authority-fork', ours: 'recovery', theirs: 'takeover' },
      { kind: 'authority-fork', change: 1, ours: 'recovery' },
      { kind: 'unknown-problem' },
    ];
    for (const problem of invalid) assert.equal(isEnvFileProblem(problem), false, JSON.stringify(problem));
  });

  it('env.sets.list accepts a set summary carrying an authority-fork problem', () => {
    const summary: EnvSetSummary = {
      setId: 'set1',
      name: 'prod',
      path: '/repo/.authdeck/prod.env',
      repoRoot: '/repo',
      remote: 'github.com/acme/api',
      fileHash: 'hash1',
      rev: 0,
      epoch: 0,
      variables: 0,
      members: 0,
      joinRequests: 0,
      headCommit: 'abc1234',
      uncommitted: false,
      problem: { problem: { kind: 'authority-fork', change: 1, ours: 'recovery', theirs: 'takeover' }, commit: null },
      lastReleaseAt: null,
    };
    assert.equal(isMethodResult('env.sets.list', { sets: [summary] }), true);
    assert.equal(
      isMethodResult('env.sets.list', {
        sets: [{ ...summary, problem: { problem: { kind: 'authority-fork', change: 0, ours: 'recovery', theirs: 'takeover' }, commit: null } }],
      }),
      false,
    );
  });

  it("only features this app knows are read from an agent's list; anything else is ignored", () => {
    assert.deepEqual(agentFeatures(['env-sets', 'later-thing']), ['env-sets']);
    assert.deepEqual(agentFeatures(['later-thing', 'start-work', 'deck', 'deck']), ['deck', 'start-work']);
    assert.deepEqual(agentFeatures(undefined), []);
    assert.deepEqual(agentFeatures('env-sets'), []);
  });
});

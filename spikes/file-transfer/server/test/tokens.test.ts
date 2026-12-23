import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TokenStore, TOKEN_PREFIX } from '../tokens.ts';

function store() {
  let now = 1_000;
  const tokens = new TokenStore({ idleMs: 100, lifetimeMs: 1_000 }, () => now);
  return { tokens, advance: (ms: number) => { now += ms; } };
}

test('a token works for its own transfer only', () => {
  const { tokens } = store();
  const token = tokens.issue({ transferId: 't1', deviceId: 'd1' });
  assert.ok(token.startsWith(TOKEN_PREFIX));
  assert.deepEqual(tokens.check(token, 't1'), { ok: true, grant: { transferId: 't1', deviceId: 'd1' } });
  assert.deepEqual(tokens.check(token, 't2'), { ok: false, refusal: 'token_wrong_transfer' });
  assert.deepEqual(tokens.check(undefined, 't1'), { ok: false, refusal: 'token_missing' });
  assert.deepEqual(tokens.check(`${TOKEN_PREFIX}forged`, 't1'), { ok: false, refusal: 'token_unknown' });
});

test('use keeps a token alive; a quiet spell or the hard deadline ends it', () => {
  const { tokens, advance } = store();
  const token = tokens.issue({ transferId: 't1', deviceId: 'd1' });
  for (let step = 0; step < 11; step++) {
    advance(90);
    assert.equal(tokens.check(token, 't1').ok, true);
  }
  advance(90); // 990 ms of steady use was fine; 1080 ms passes the 1000 ms hard deadline
  assert.deepEqual(tokens.check(token, 't1'), { ok: false, refusal: 'token_expired' });
  const quiet = tokens.issue({ transferId: 't1', deviceId: 'd1' });
  advance(100);
  assert.deepEqual(tokens.check(quiet, 't1'), { ok: false, refusal: 'token_expired' });
});

test('a finished transfer refuses its tokens as used', () => {
  const { tokens } = store();
  const token = tokens.issue({ transferId: 't1', deviceId: 'd1' });
  tokens.revokeTransfer('t1');
  assert.deepEqual(tokens.check(token, 't1'), { ok: false, refusal: 'token_used' });
});

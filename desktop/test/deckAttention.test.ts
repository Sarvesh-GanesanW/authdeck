import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deckBridgeErrorCode } from '../src/shared/deckBridge.ts';
import { attentionNotice, bringForwardWithoutFocus } from '../src/main/deck/attention.ts';

describe('deck attention', () => {
  it('names the set and the computer, never the command line or its arguments', () => {
    const notice = attentionNotice({
      reason: 'env-release',
      title: 'Studio Mac asks for payments-prod',
      body: 'npm run deploy -- --token=hunter2. Allow or deny it in the deck.',
    });
    assert.equal(notice.title, 'Studio Mac asks for payments-prod');
    assert.ok(!`${notice.title} ${notice.body}`.includes('npm run deploy'), 'no command line');
    assert.ok(!`${notice.title} ${notice.body}`.includes('hunter2'), 'no argument');
    assert.equal(notice.body, 'Allow or deny it in the deck.');
  });

  it('writes a body for every reason, with or without one from the page', () => {
    for (const reason of ['env-release', 'env-change', 'env-join', 'vault-approve']) assert.ok(attentionNotice({ reason, title: 't' }).body.length > 0, reason);
  });

  it('refuses an unknown reason or a missing title', () => {
    for (const input of [{ reason: 'toString', title: 't' }, { reason: 'other', title: 't' }, { reason: 'env-join' }, null, 'x']) {
      assert.throws(() => attentionNotice(input), (err: unknown) => deckBridgeErrorCode(err) === 'bad-name', JSON.stringify(input));
    }
  });

  it('brings the window forward without focusing it', () => {
    const calls: string[] = [];
    const window = { isDestroyed: () => false, showInactive: () => void calls.push('showInactive'), moveTop: () => void calls.push('moveTop'), focus: () => void calls.push('focus'), show: () => void calls.push('show') };
    bringForwardWithoutFocus(window);
    assert.deepEqual(calls, ['showInactive', 'moveTop']);
  });
});

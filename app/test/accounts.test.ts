import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AccountView, NewAccount } from '../src/auth/contract';
import { accountProblems, keptViews, toAccountRecord } from '../src/auth/engine/accounts';

const manual: NewAccount = { issuer: 'GitHub', label: 'ada', secret: 'jbsw y3dp ehpk 3pxp', type: 'totp', algorithm: 'SHA1', digits: 6, period: 30 };

describe('accounts', () => {
  it('accepts a key typed with spaces and lower case, and stores it canonically', () => {
    assert.deepEqual(accountProblems(manual), []);
    assert.equal(toAccountRecord(manual, 0).secret, 'JBSWY3DPEHPK3PXP');
  });

  it('explains a missing name, a short key and a mistyped character', () => {
    assert.match(accountProblems({ ...manual, issuer: '', label: ' ' })[0]!, /Give the account a name/);
    assert.match(accountProblems({ ...manual, secret: 'JBSWY3DP' })[0]!, /at least 16/);
    assert.match(accountProblems({ ...manual, secret: 'JBSWY3DPEHPK3PX0' })[0]!, /0, 1 or 8/);
    assert.match(accountProblems({ ...manual, digits: 9 })[0]!, /6 to 8 digits/);
  });

  it('fixes Steam accounts to five characters every 30 seconds', () => {
    const record = toAccountRecord({ ...manual, type: 'steam', digits: 6, period: 60 }, 3);
    assert.deepEqual([record.digits, record.period, record.position], [5, 30, 3]);
  });

  it('keeps what the screens have where nothing changed', () => {
    const view = (id: string, label = 'ada'): AccountView => ({ id, issuer: 'GitHub', label, type: 'totp', algorithm: 'SHA1', digits: 6, period: 30, team: null });
    const was = [view('a'), view('b'), view('c')];
    assert.equal(keptViews(was, [view('a'), view('b'), view('c')]), was);

    const renamed = keptViews(was, [view('a'), view('b', 'grace'), view('c')]);
    assert.notEqual(renamed, was);
    assert.deepEqual(renamed.map((a) => a.label), ['ada', 'grace', 'ada']);
    assert.deepEqual([renamed[0] === was[0], renamed[1] === was[1], renamed[2] === was[2]], [true, false, true]);

    // One less, another order and an empty vault are all news.
    assert.deepEqual(keptViews(was, [view('a'), view('c')]).map((a) => a.id), ['a', 'c']);
    assert.deepEqual(keptViews(was, [view('c'), view('b'), view('a')]).map((a) => a.id), ['c', 'b', 'a']);
    assert.deepEqual(keptViews(was, []), []);
  });
});

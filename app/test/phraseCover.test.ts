/**
 * The vault locks while a sheet is open: a new recovery phrase is covered and comes back after an
 * unlock (real engine, test/engine/phraseCover.mts); sheets that take a typed secret close.
 */
import './native';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';

import { engineActions } from '../src/auth/engine/engine';
import { useAuthUi } from '../src/auth/ui';

const APP = path.dirname(__dirname);
const STALE = /out of date/;

function run(name: string): Record<string, any> {
  const out = execFileSync(process.execPath, ['--import', 'tsx', path.join(APP, 'test/engine/phraseCover.mts'), name], { cwd: APP, encoding: 'utf8', timeout: 120_000 });
  const line = out.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `no result from ${name}`);
  return JSON.parse(line.slice('RESULT '.length));
}

const COVERED = { covered: true, wordsInState: 0, engineGives: 'nothing' };

describe('a lock while the recovery phrase is on screen', () => {
  it('a phone background lock mid-setup keeps the flow, covers the words, and shows them again after unlock', () => {
    const r = run('background-lock-mid-setup');
    assert.equal(r.status, 'locked');
    assert.deepEqual(r.locked, { surface: 'intro', ...COVERED });
    assert.equal(r.sameWordsAfterUnlock, true);
    assert.deepEqual(r.confirm, { saved: true });
  });
  it('"I don\'t have my phrase" is covered the same way and its flow still confirms', () => {
    const r = run('replace-without-phrase-covered');
    assert.deepEqual(r.locked, { surface: 'recovery-setup', ...COVERED });
    assert.equal(r.sameWordsAfterUnlock, true);
    assert.deepEqual(r.confirm, { saved: true });
  });
  it('closing the sheet while covered ends the flow', () => {
    const r = run('close-while-covered');
    assert.equal(r.surface, null);
    assert.equal(r.phrase, null);
    assert.match(r.confirm, STALE);
  });
});

describe('a lock while a typed secret is on screen', () => {
  beforeEach(() => useAuthUi.setState({ surface: null, returnTo: null, phrase: null }));

  it('closes restore', () => {
    useAuthUi.getState().open('restore');
    engineActions.lock();
    assert.equal(useAuthUi.getState().surface, null);
  });
  it('closes add-account, back to the vault it was opened from', () => {
    useAuthUi.getState().open('vault');
    useAuthUi.getState().open('add-account');
    engineActions.lock();
    assert.equal(useAuthUi.getState().surface, 'vault');
  });
  it('closes the phrase change while the current words are being typed (no new phrase yet)', () => {
    useAuthUi.getState().open('recovery-setup');
    engineActions.lock();
    assert.equal(useAuthUi.getState().surface, null);
  });
});

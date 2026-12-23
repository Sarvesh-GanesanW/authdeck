// Security review of the computer deck (branch computer-deck): the deck's auto-lock (5 minutes
// without use, 1 minute hidden, at once when the computer locks or sleeps) locks the vault, but a
// recovery phrase on screen stayed on screen.
//
// Attack: the person makes a vault in the deck, the phrase is up, and they step away or close the
// deck window. A minute later the deck "locks". Someone who opens the deck from the tray (or sits
// at the computer after the screen lock is undone) still reads the 12 words, restores the vault on
// their own phone, and takes every 2FA code (removing the deck from the vault).
//
// Changed after the first fix: this PoC used to assert that the phrase screen closes on a lock.
// Closing threw the setup away on phones too (60 s in the background locks), leaving a vault with
// no saved phrase. The property that matters is that no word stays reachable, so it now asserts
// that: after the lock (real engine, real surface store) no phrase word is in the surface state and
// the engine gives none out, the sheet shows a cover instead, and an unlock brings the same words.
//
// Expected: fails while any word is reachable after the lock, or while the cover is missing.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const APP = path.dirname(path.dirname(__dirname));

describe('computer deck review: the recovery phrase after an auto-lock', () => {
  it('covers the recovery phrase when the vault locks, and shows the same words after an unlock', () => {
    const out = execFileSync(process.execPath, ['--import', 'tsx', path.join(APP, 'test/engine/phraseCover.mts'), 'lock-covers-phrase'], { cwd: APP, encoding: 'utf8', timeout: 120_000 });
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    assert.ok(line, 'no result from the phrase scenario');
    const r = JSON.parse(line.slice('RESULT '.length));
    assert.equal(r.shownBefore, true, 'The phrase was never shown, so the lock proves nothing.');
    assert.equal(r.locked.wordsInState, 0, 'The vault locked but phrase words are still in the surface state.');
    assert.equal(r.locked.engineGives, 'nothing', 'The vault locked but the engine still hands out the phrase.');
    assert.equal(r.locked.covered, true, 'The vault locked but the phrase sheet shows no cover.');
    assert.equal(r.sameWordsAfterUnlock, true, 'After an unlock the phrase did not come back.');
  });
});

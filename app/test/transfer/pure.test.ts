/**
 * The pure parts of file transfer: reply and event shape checks, where the feature shows, the
 * words, the list rows, and saved state read back.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { agentFeatures, isMethodResult, readSessionMessage } from '../../src/net/messages';
import { FILE_TRANSFER_FEATURE, type AgentInfo } from '../../src/protocol';
import { activeRows, incomingSentence, nameParts, overallProgress, rowView } from '../../src/screens/transfer/view';
import type { TransferRow } from '../../src/transfer/controller';
import { readSavedTransfers } from '../../src/transfer/saved';
import { transferOfferedFor, transfersCanRun } from '../../src/transfer/support';
import { failureWords, sizeWords, speedWords, timeLeftWords } from '../../src/transfer/words';
import { PIN, id, token } from './harness';

const ticket = { transferId: id(1), token: token(1), port: 47475, spkiSha256: PIN };

describe('file replies and events from the computer', () => {
  it('lists file-transfer among the features it knows', () => {
    assert.deepEqual(agentFeatures(['file-transfer', 'env-sets', 'later']), ['env-sets', 'file-transfer']);
    assert.deepEqual(agentFeatures(['file-transfer']), [FILE_TRANSFER_FEATURE]);
  });

  it('accepts well-formed replies, the no-room refusal included', () => {
    assert.ok(isMethodResult('file.offer', { ...ticket, name: 'a.txt', size: 3, chunkSize: 16 * 1024 * 1024 }));
    assert.ok(isMethodResult('file.offer', { port: 47475, spkiSha256: PIN, refused: 'insufficient_space', needed: 10, free: 2 }));
    assert.ok(isMethodResult('file.pull', { ...ticket, name: 'a.txt', size: 3, chunkSize: 1024 * 1024 }));
    assert.ok(isMethodResult('file.token', ticket));
    assert.ok(isMethodResult('file.cancel', { port: 47475, spkiSha256: PIN }));
  });

  it('refuses damaged replies', () => {
    assert.ok(!isMethodResult('file.token', { ...ticket, spkiSha256: PIN.toUpperCase() }), 'the pin is lowercase hex');
    assert.ok(!isMethodResult('file.token', { ...ticket, transferId: 'x'.repeat(32) }));
    assert.ok(!isMethodResult('file.token', { ...ticket, token: 'bearer' }));
    assert.ok(!isMethodResult('file.token', { ...ticket, port: 70000 }));
    assert.ok(!isMethodResult('file.offer', { ...ticket, name: '', size: 3, chunkSize: 1024 * 1024 }));
    assert.ok(!isMethodResult('file.offer', { ...ticket, name: 'a', size: 3, chunkSize: 65 * 1024 * 1024 }));
    assert.ok(!isMethodResult('file.offer', { port: 47475, spkiSha256: PIN, refused: 'other', needed: 1, free: 0 }));
    assert.ok(!isMethodResult('file.pull', { ...ticket, name: 'a', size: -1, chunkSize: 1024 * 1024 }));
  });

  it('reads file.offered as a file event, and a damaged one as malformed', () => {
    const good = readSessionMessage(JSON.stringify({ event: 'file.offered', data: { offerId: id(2), name: 'r.pdf', size: 9 } }));
    assert.equal(good.kind, 'file-event');
    const bad = readSessionMessage(JSON.stringify({ event: 'file.offered', data: { offerId: 'nope', name: 'r.pdf', size: 9 } }));
    assert.equal(bad.kind, 'malformed');
  });
});

describe('where file transfer shows', () => {
  const agent = (features?: AgentInfo['features']): AgentInfo => ({ agentId: 'a1', name: 'Mac', platform: 'macos', version: '0.5.0', protocol: 2, features });

  it('runs only in a phone build with the native module', () => {
    assert.equal(transfersCanRun('native', true, false), true);
    assert.equal(transfersCanRun('native', false, false), false, 'no native module');
    assert.equal(transfersCanRun('computer-deck', true, false), false, 'the computer deck');
    assert.equal(transfersCanRun('browser', true, false), false, 'the browser');
    assert.equal(transfersCanRun('browser', false, false), false);
  });

  it('is offered only for the active computer, and only when its agent lists the feature', () => {
    assert.equal(transferOfferedFor(true, agent(['file-transfer']), 'a1'), true);
    assert.equal(transferOfferedFor(true, agent(['env-sets']), 'a1'), false);
    assert.equal(transferOfferedFor(true, agent(undefined), 'a1'), false);
    assert.equal(transferOfferedFor(true, agent(['file-transfer']), 'other'), false);
    assert.equal(transferOfferedFor(false, agent(['file-transfer']), 'a1'), false, 'deck, web, or no module');
    assert.equal(transferOfferedFor(true, null, 'a1'), false);
  });
});

describe('transfer words', () => {
  it('reads sizes, speeds and time left the way phones do', () => {
    assert.equal(sizeWords(0), '0 bytes');
    assert.equal(sizeWords(999), '999 bytes');
    assert.equal(sizeWords(4_200_000), '4.2 MB');
    assert.equal(sizeWords(120_000_000), '120 MB');
    assert.equal(sizeWords(1_840_000_000), '1.8 GB');
    assert.equal(speedWords(12_400_000), '12 MB/s');
    assert.equal(speedWords(0), null);
    assert.equal(timeLeftWords(100, 20), '5 s left');
    assert.equal(timeLeftWords(600, 2), '5 min left');
    assert.equal(timeLeftWords(4800, 1), '1 h 20 min left');
    assert.equal(timeLeftWords(10, 0), null);
  });

  it('never shows the protocol’s own terms', () => {
    const codes = ['bad_input', 'source_unreadable', 'pin_mismatch', 'unreachable', 'insufficient_space', 'disk_full', 'transfer_unknown', 'source_changed', 'chunk_mismatch', 'too_many_retries', 'not_allowed', 'unknown_transfer', 'internal'] as const;
    for (const code of codes) {
      for (const direction of ['upload', 'download'] as const) {
        const { message } = failureWords(code, direction, 'Mac');
        assert.doesNotMatch(message.toLowerCase(), /\btoken|\bchunk|\bpin\b|spki|tls|http/, `${code} ${direction}: ${message}`);
      }
    }
  });

  it('says a changed identity means pairing again, and offers no Try again', () => {
    const words = failureWords('pin_mismatch', 'upload', 'Mac');
    assert.match(words.message, /identity changed/);
    assert.match(words.message, /Pair Mac again/);
    assert.equal(words.canRetry, false);
  });
});

describe('transfer list rows', () => {
  const row = (patch: Partial<TransferRow>): TransferRow => ({
    transferId: id(1),
    agentId: 'a1',
    direction: 'upload',
    name: 'clip.mov',
    size: 1_000_000_000,
    bytesDone: 250_000_000,
    bytesPerSecond: 25_000_000,
    state: 'running',
    ...patch,
  });

  it('shows name, direction, progress, speed and time left for a running transfer, with Pause and Cancel', () => {
    const view = rowView(row({}), 'Mac', 'android');
    assert.equal(view.direction, 'To Mac');
    assert.equal(view.progress, 0.25);
    assert.equal(view.status, '250 MB of 1 GB');
    assert.equal(view.speed, '25 MB/s');
    assert.equal(view.timeLeft, '30 s left');
    assert.deepEqual(view.actions, ['cancel', 'pause']);
  });

  it('offers Resume when paused, Open when a download is saved, Try again when it can help', () => {
    assert.deepEqual(rowView(row({ state: 'paused' }), 'Mac', 'android').actions, ['cancel', 'resume']);
    const saved = rowView(row({ state: 'done', direction: 'download', savedUri: 'content://x', savedName: 'clip (1).mov' }), 'Mac', 'android');
    assert.deepEqual(saved.actions, ['remove', 'open']);
    assert.equal(saved.status, 'Saved as clip (1).mov');
    assert.equal(saved.direction, 'From Mac');
    const failed = rowView(row({ state: 'failed', failure: { message: 'Couldn’t reach Mac.', canRetry: true } }), 'Mac', 'android');
    assert.deepEqual(failed.actions, ['remove', 'retry']);
    assert.equal(failed.problem, 'Couldn’t reach Mac.');
    assert.deepEqual(rowView(row({ state: 'failed', failure: { message: 'x', canRetry: false } }), 'Mac', 'android').actions, ['remove']);
  });

  it('counts running and waiting transfers for the indicator, with their progress together', () => {
    const rows = [row({}), row({ transferId: id(2), state: 'waiting-token', bytesDone: 750_000_000 }), row({ transferId: id(3), state: 'done' })];
    assert.equal(activeRows(rows).length, 2);
    assert.equal(overallProgress(activeRows(rows)), 0.5);
  });

  it('titles one offer with its name and size, several with a count', () => {
    const offer = { offerId: id(1), agentId: 'a1', computerName: 'Mac', name: 'r.pdf', size: 3_000_000 };
    assert.equal(incomingSentence([offer]), 'Mac wants to send you r.pdf (3 MB)');
    assert.equal(incomingSentence([offer, { ...offer, offerId: id(2) }]), 'Mac wants to send you 2 files (6 MB)');
  });
});

describe('saved transfer state', () => {
  it('reads back what was saved and drops what does not fit', () => {
    const saved = readSavedTransfers(
      JSON.stringify({
        owners: { [id(1)]: { agentId: 'a1', sourceUri: 'content://x' }, nope: { agentId: 'a1' }, [id(2)]: { agentId: '__bad id__' } },
        pausedByPerson: [id(1), 'x'],
        autoSave: ['a1', 5],
        cancels: [{ agentId: 'a1', transferId: id(3) }, { agentId: 'a1' }],
      }),
    );
    assert.deepEqual(saved, {
      owners: { [id(1)]: { agentId: 'a1', sourceUri: 'content://x' } },
      pausedByPerson: [id(1)],
      autoSave: ['a1'],
      cancels: [{ agentId: 'a1', transferId: id(3) }],
    });
    assert.deepEqual(readSavedTransfers('not json').autoSave, []);
    assert.deepEqual(readSavedTransfers(null).owners, {});
  });
});

describe('a long file name', () => {
  it('is split before its last twelve letters, and no space is lost there', () => {
    assert.deepEqual(nameParts('invoice.pdf'), ['invoice.pdf', '']);
    assert.deepEqual(nameParts('a picture of the harbor in May.jpg'), ['a picture of the harbo', 'r in May.jpg']);
    assert.deepEqual(nameParts('minutes of the meeting 2026-01.pdf'), ['minutes of the meeting', '\u00a02026-01.pdf']);
    assert.deepEqual(nameParts('minutes of all the meetings 26-01-14.pdf'), ['minutes of all the meetings\u00a0', '26-01-14.pdf']);
  });
});

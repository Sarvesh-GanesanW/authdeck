/** What the transfer screens say of many files: how they are sorted, counted, cut short and explained. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { firstOf, firstStopped, rowGroups, signOf, stoppedTitle, transfersLabel, triesAgain, waitingWords } from '../../src/screens/transfer/view';
import type { QueuedSend, TransferRow, UnsentFile } from '../../src/transfer/controller';
import { id } from './harness';

let made = 0;
const row = (patch: Partial<TransferRow>): TransferRow => ({ transferId: id(++made), agentId: 'mac', direction: 'upload', name: `f${made}`, size: 100, bytesDone: 0, bytesPerSecond: 0, state: 'running', ...patch });
const unsent = (patch: Partial<UnsentFile>): UnsentFile => ({ key: `send-${++made}`, agentId: 'mac', computerName: 'Mac', direction: 'upload', name: `f${made}`, size: 100, reason: 'No.', canRetry: true, uri: 'content://1', ...patch });
const send = (agentId = 'mac'): QueuedSend => ({ sendId: `send-${++made}`, agentId, computerName: agentId === 'mac' ? 'Mac' : 'Desktop', file: { uri: 'content://1', name: 'x', size: 1 } });

describe('a long list', () => {
  it('shows the first and counts the rest, but never leaves out a single one', () => {
    const items = Array.from({ length: 1000 }, (_, i) => i);
    assert.deepEqual(firstOf(items, 20), { first: items.slice(0, 20), more: 980 });
    assert.deepEqual(firstOf(items.slice(0, 21), 20), { first: items.slice(0, 21), more: 0 });
    assert.deepEqual(firstOf(items.slice(0, 22), 20).more, 2);
    assert.deepEqual(firstOf([], 20), { first: [], more: 0 });
  });

  it('is cut short where a thousand transfers stopped as well, and says how many are left out', () => {
    const rows = Array.from({ length: 1000 }, () => row({ state: 'failed' }));
    const waiting = Array.from({ length: 5 }, () => unsent({}));
    assert.deepEqual(firstStopped(rows, waiting, 20), { rows: rows.slice(0, 20), unsent: [], more: 985 });
    assert.deepEqual(firstStopped(rows.slice(0, 18), waiting, 20), { rows: rows.slice(0, 18), unsent: waiting.slice(0, 2), more: 3 });
    assert.deepEqual(firstStopped(rows.slice(0, 1), waiting, 20), { rows: rows.slice(0, 1), unsent: waiting, more: 0 });
  });

  it('shows what moves before what waits for its next try', () => {
    const rows = [...Array.from({ length: 30 }, () => row({ state: 'failed', queued: true })), row({}), row({ state: 'paused' })];
    assert.deepEqual(rowGroups(rows).underWay.slice(0, 3), [rows[30], rows[31], rows[0]]);
  });

  it('puts what stopped apart from what is on its way and what is over, each in its order', () => {
    const rows = [row({}), row({ state: 'done' }), row({ state: 'failed' }), row({ state: 'paused' }), row({ state: 'waiting-token' }), row({ state: 'cancelled' }), row({ state: 'failed', queued: true })];
    const { underWay, stopped, over } = rowGroups(rows);
    assert.deepEqual(underWay, [rows[0], rows[3], rows[4], rows[6]], 'one that waits for its next try is on its way again');
    assert.deepEqual(stopped, [rows[2]]);
    assert.deepEqual(over, [rows[1], rows[5]]);
  });
});

describe('what did not get through', () => {
  const failed = (canRetry: boolean, direction: TransferRow['direction'] = 'upload') => row({ state: 'failed', direction, failure: { message: 'x', canRetry } });

  it('is named by the way it goes', () => {
    assert.equal(stoppedTitle([failed(true)], [unsent({})]), 'Not sent');
    assert.equal(stoppedTitle([failed(true, 'download')], []), 'Not saved');
    assert.equal(stoppedTitle([failed(true, 'download')], [unsent({})]), 'Not sent or saved');
  });

  it('counts what one button can try again', () => {
    assert.equal(triesAgain([failed(true), failed(false)], [unsent({}), unsent({ canRetry: false })]), 2);
    assert.equal(triesAgain([], []), 0);
  });
});

describe('why files wait', () => {
  const mac = { agentId: 'mac', name: 'Mac' };

  it('says that a few move at a time, and that the app starts the next ones', () => {
    assert.equal(waitingWords([send(), send()], mac, null), '3 files move at a time. The next ones start while AuthDeck is open.');
  });

  it('says that they wait for a computer that is not connected', () => {
    assert.equal(waitingWords([send()], null, null), 'They start when Mac is connected again.');
    assert.equal(waitingWords([send(), send('desktop'), send('desktop')], mac, null), '3 files move at a time. The next ones start while AuthDeck is open. The ones for Desktop start when it is connected again.');
    assert.equal(waitingWords([send(), send('desktop')], null, null), 'They start when Mac or Desktop is connected again.');
  });

  it('quotes the computer that takes no more, and only that one', () => {
    const held = { agentId: 'mac', words: 'This device already has 16 transfers open. Finish or cancel some first.' };
    assert.equal(waitingWords([send()], mac, held), `Mac says: ${held.words}`);
    assert.equal(waitingWords([send('desktop')], { agentId: 'desktop', name: 'Desktop' }, held), '3 files move at a time. The next ones start while AuthDeck is open.');
    assert.equal(waitingWords([send()], null, held), 'They start when Mac is connected again.');
  });
});

describe('the button and the sign that open the list', () => {
  const view = (patch: Partial<Parameters<typeof signOf>[0]>) => ({ rows: [], queued: [], queuedSends: [], unsent: [], ...patch });

  it('the button counts what moves and what waits, and else what stopped', () => {
    assert.equal(transfersLabel(view({})), 'Transfers');
    assert.equal(transfersLabel(view({ rows: [row({}), row({ state: 'done' })] })), 'Transfers (1 moving)');
    assert.equal(transfersLabel(view({ rows: [row({})], queuedSends: [send(), send()], unsent: [unsent({})] })), 'Transfers (1 moving, 2 waiting)');
    assert.equal(transfersLabel(view({ queuedSends: [send()] })), 'Transfers (1 waiting)');
    assert.equal(transfersLabel(view({ rows: [row({ state: 'failed' })], unsent: [unsent({}), unsent({})] })), 'Transfers (3 stopped)');
  });

  it('the sign stays while files wait, also in the moment between two files', () => {
    assert.equal(signOf(view({ rows: [row({ state: 'done' })], unsent: [unsent({})] })), null);
    assert.deepEqual(signOf(view({ rows: [row({ size: 100, bytesDone: 50 }), row({ size: 300, bytesDone: 50 })], queuedSends: [send()] })), {
      percent: 25,
      glyph: 'upload',
      words: '2 files moving, 25 percent, 1 waiting',
    });
    assert.deepEqual(signOf(view({ rows: [row({ direction: 'download', size: 10, bytesDone: 1 })] })), { percent: 10, glyph: 'download', words: '1 file moving, 10 percent' });
    const offer = { offerId: id(1), agentId: 'mac', computerName: 'Mac', name: 'x', size: 1 };
    assert.deepEqual(signOf(view({ queued: [offer, offer] })), { percent: 0, glyph: 'download', words: '2 files waiting' });
    assert.equal(signOf(view({ queued: [offer], queuedSends: [send()] }))!.glyph, 'upload', 'both ways: the arrow of sending');
  });
});

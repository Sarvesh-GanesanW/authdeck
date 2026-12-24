/** The Activity panel's transfer rows and the notifications they give, fed the agent's transfer events. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TransferEvent } from '../../agent/src/events.ts';
import { TRANSFER_ROW_LIMIT, TransferBook, WAITING_ROWS_SHOWN, shortFolder, type DeviceNames } from '../src/shared/transfers.ts';

const names: DeviceNames = { name: (id) => (id === 'pixel' ? 'Pixel 8' : 'A device'), isConnected: (id) => id === 'pixel' };
const RECEIVE_DIR = '/Users/ada/Downloads/AuthDeck';
const offer = (offerId: string, name = 'photo.jpg', size = 1000) => ({ offerId, deviceId: 'pixel', name, size });
const download = (transferId: string, name = 'photo.jpg') => ({ transferId, deviceId: 'pixel', direction: 'download' as const, name });
const upload = (transferId: string, name = 'scan.pdf') => ({ transferId, deviceId: 'pixel', direction: 'upload' as const, name });

function book() {
  let now = 1000;
  const transfers = new TransferBook(() => now++);
  const apply = (event: TransferEvent) => transfers.apply(event, names, RECEIVE_DIR);
  return { transfers, apply, rows: () => transfers.views(names) };
}

describe('sending a file', () => {
  it('waits for the phone, moves with progress, and ends as sent with a notification that names no path', () => {
    const { transfers, apply, rows } = book();
    assert.equal(apply({ type: 'transfer.offered', ...offer('o1') }), null);
    assert.deepEqual(rows().map((r) => [r.rowId, r.direction, r.state, r.deviceName, r.deviceConnected]), [['o1', 'send', 'waiting', 'Pixel 8', true]]);
    assert.deepEqual(transfers.cancelIds('o1'), ['o1'], 'a waiting offer is cancelled by its offer id');
    apply({ type: 'transfer.offerEnded', ...offer('o1'), outcome: 'accepted', transferId: 't1' });
    assert.deepEqual(transfers.cancelIds('o1'), ['t1'], 'a taken one by its transfer');
    apply({ type: 'transfer.progress', ...download('t1'), bytesDone: 400, bytesTotal: 1000, bytesPerSecond: 2000 });
    assert.deepEqual(rows().map((r) => [r.state, r.bytesDone, r.bytesPerSecond]), [['moving', 400, 2000]]);
    const notice = apply({ type: 'transfer.ended', ...download('t1'), outcome: 'done' });
    assert.deepEqual(notice, { title: 'AuthDeck', body: 'Sent photo.jpg to Pixel 8', deviceName: 'Pixel 8', showRowId: null });
    assert.deepEqual(rows().map((r) => [r.state, r.bytesDone, r.canShow]), [['done', 1000, false]]);
    assert.deepEqual(transfers.cancelIds('o1'), [], 'nothing to cancel once over');
  });

  it('says in plain words why a send did not happen', () => {
    const { apply, rows } = book();
    const endings = ['declined', 'expired', 'changed', 'cancelled'] as const;
    for (const [index, outcome] of endings.entries()) {
      apply({ type: 'transfer.offered', ...offer(`o${index}`) });
      apply({ type: 'transfer.offerEnded', ...offer(`o${index}`), outcome });
    }
    assert.deepEqual(
      rows().reverse().map((r) => [r.state, r.reason]),
      [
        ['failed', 'Pixel 8 declined it'],
        ['failed', "Pixel 8 didn't take it in time"],
        ['failed', 'It changed on this computer before Pixel 8 took it'],
        ['cancelled', 'Cancelled before it was taken'],
      ],
    );
  });

  it('a download the phone stops is not sent; one cancelled says so', () => {
    const { apply, rows } = book();
    apply({ type: 'transfer.offered', ...offer('o1') });
    apply({ type: 'transfer.offerEnded', ...offer('o1'), outcome: 'accepted', transferId: 't1' });
    apply({ type: 'transfer.ended', ...download('t1'), outcome: 'expired' });
    apply({ type: 'transfer.offered', ...offer('o2') });
    apply({ type: 'transfer.offerEnded', ...offer('o2'), outcome: 'accepted', transferId: 't2' });
    apply({ type: 'transfer.ended', ...download('t2'), outcome: 'cancelled' });
    assert.deepEqual(rows().map((r) => [r.rowId, r.state, r.reason]), [['o2', 'cancelled', 'Cancelled'], ['o1', 'failed', 'Pixel 8 stopped downloading it']]);
  });
});

describe('receiving a file', () => {
  it('shows a row from the first progress, and "<phone> sent <name>" with the saved name, clickable to show it', () => {
    const { transfers, apply, rows } = book();
    apply({ type: 'transfer.progress', ...upload('t9'), bytesDone: 10, bytesTotal: 50, bytesPerSecond: 5 });
    assert.deepEqual(rows().map((r) => [r.rowId, r.direction, r.state, r.size]), [['t9', 'receive', 'moving', 50]]);
    assert.deepEqual(transfers.cancelIds('t9'), ['t9']);
    const notice = apply({ type: 'transfer.ended', ...upload('t9'), outcome: 'done', savedPath: `${RECEIVE_DIR}/scan (1).pdf` });
    assert.deepEqual(notice, { title: 'AuthDeck', body: 'Pixel 8 sent scan (1).pdf', deviceName: 'Pixel 8', showRowId: 't9' });
    assert.ok(!notice!.body.includes('/'), 'never a path in the body');
    assert.deepEqual(rows().map((r) => [r.name, r.state, r.canShow]), [['scan (1).pdf', 'done', true]]);
    assert.deepEqual(transfers.saved('t9'), { path: `${RECEIVE_DIR}/scan (1).pdf`, folder: RECEIVE_DIR });
  });

  it('a Windows path still gives just the name', () => {
    const { apply } = book();
    const notice = apply({ type: 'transfer.ended', ...upload('t1', 'a.txt'), outcome: 'done', savedPath: 'C:\\Users\\Ada\\Downloads\\AuthDeck\\a.txt' });
    assert.equal(notice?.body, 'Pixel 8 sent a.txt');
  });

  it('uses event.receiveDir over the current receiveDir when the folder changed mid-upload', () => {
    const { transfers, apply } = book();
    const originalDir = '/Users/ada/Downloads/Original';
    apply({
      type: 'transfer.ended',
      ...upload('t-moved', 'scan.pdf'),
      outcome: 'done',
      savedPath: `${originalDir}/scan.pdf`,
      receiveDir: originalDir,
    });
    assert.deepEqual(transfers.saved('t-moved'), { path: `${originalDir}/scan.pdf`, folder: originalDir });
  });
});

describe('the row limit', () => {
  it('drops the oldest finished rows first and never an open one', () => {
    const { apply, rows } = book();
    apply({ type: 'transfer.offered', ...offer('open') });
    for (let i = 0; i < TRANSFER_ROW_LIMIT + 5; i++) {
      apply({ type: 'transfer.offered', ...offer(`o${i}`) });
      apply({ type: 'transfer.offerEnded', ...offer(`o${i}`), outcome: 'declined' });
    }
    const ids = rows().map((r) => r.rowId);
    assert.equal(ids.length, TRANSFER_ROW_LIMIT);
    assert.ok(ids.includes('open'));
    assert.equal(ids[0], `o${TRANSFER_ROW_LIMIT + 4}`);
  });
});

describe('hundreds of files for one phone', () => {
  const MANY = 1000;

  it('shows the ones it takes next and one row for the rest, which cancels them all', () => {
    const { transfers, apply, rows } = book();
    for (let i = 0; i < MANY; i++) apply({ type: 'transfer.offered', ...offer(`o${i}`) });
    apply({ type: 'transfer.offerEnded', ...offer('o0'), outcome: 'accepted', transferId: 't0' });
    const shown = rows();
    assert.equal(shown.length, 1 + WAITING_ROWS_SHOWN + 1, 'the one on its way, the next ones and the rest');
    const [rest] = shown;
    const hidden = MANY - 1 - WAITING_ROWS_SHOWN;
    assert.deepEqual([rest!.name, rest!.size, rest!.state, rest!.deviceName], [`${hidden} more files`, hidden * 1000, 'waiting', 'Pixel 8']);
    assert.deepEqual(shown.at(-1)!.rowId, 'o0');
    assert.deepEqual(shown.at(-2)!.rowId, 'o1');
    assert.ok(rest!.rowId.length <= 64, 'an id the window may send back');
    const cancelled = transfers.cancelIds(rest!.rowId);
    assert.equal(cancelled.length, hidden);
    assert.ok(!cancelled.includes('o1') && cancelled.includes(`o${MANY - 1}`));

    // The rest keeps its row while the line gets shorter.
    apply({ type: 'transfer.offerEnded', ...offer('o1'), outcome: 'accepted', transferId: 't1' });
    assert.deepEqual([rows()[0]!.rowId, rows()[0]!.name], [rest!.rowId, `${hidden - 1} more files`]);
  });

  it('a single file more is a row of its own', () => {
    const { apply, rows } = book();
    for (let i = 0; i <= WAITING_ROWS_SHOWN; i++) apply({ type: 'transfer.offered', ...offer(`o${i}`) });
    assert.equal(rows()[0]!.rowId, `o${WAITING_ROWS_SHOWN}`);
    assert.equal(rows().length, WAITING_ROWS_SHOWN + 1);
  });
});

describe('shortFolder', () => {
  it('writes the home folder as ~', () => {
    assert.equal(shortFolder('/Users/ada/Downloads/AuthDeck', '/Users/ada'), '~/Downloads/AuthDeck');
    assert.equal(shortFolder('/Users/adam/x', '/Users/ada'), '/Users/adam/x');
    assert.equal(shortFolder('C:\\Users\\Ada\\Downloads\\AuthDeck', 'C:\\Users\\Ada'), '~\\Downloads\\AuthDeck');
    assert.equal(shortFolder('/Volumes/Photos', '/Users/ada'), '/Volumes/Photos');
  });
});

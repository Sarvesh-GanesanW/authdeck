import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { TOGETHER_MS, TransferNotices } from '../src/main/transferNotices.ts';
import type { TransferNotice } from '../src/shared/transfers.ts';

const received = (n: number, deviceName = 'Pixel 8'): TransferNotice => ({ title: 'AuthDeck', body: `${deviceName} sent photo${n}.jpg`, deviceName, showRowId: `row${n}` });
const sent = (n: number, deviceName = 'Pixel 8'): TransferNotice => ({ title: 'AuthDeck', body: `Sent file${n}.txt to ${deviceName}`, deviceName, showRowId: null });

describe('notifications of finished files', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => mock.timers.reset());

  function setup() {
    const shown: { body: string; showRowId: string | null }[] = [];
    const notices = new TransferNotices(({ body, showRowId }) => shown.push({ body, showRowId }));
    return { notices, shown };
  }

  it('one file is told at once, and once', () => {
    const { notices, shown } = setup();
    notices.add(received(1));
    assert.deepEqual(shown, [{ body: 'Pixel 8 sent photo1.jpg', showRowId: 'row1' }]);
    mock.timers.tick(60_000);
    assert.equal(shown.length, 1);
  });

  it('a thousand files that arrive together are two notifications, not a thousand', () => {
    const { notices, shown } = setup();
    for (let n = 1; n <= 1000; n++) {
      notices.add(received(n));
      mock.timers.tick(20);
    }
    assert.equal(shown.length, 1, 'the first');
    mock.timers.tick(TOGETHER_MS);
    assert.deepEqual(shown.slice(1), [{ body: 'Pixel 8 sent 999 more files', showRowId: 'row1000' }]);
  });

  it('the second of two is told by its name', () => {
    const { notices, shown } = setup();
    notices.add(sent(1));
    notices.add(sent(2));
    mock.timers.tick(TOGETHER_MS);
    assert.deepEqual(shown.map((s) => s.body), ['Sent file1.txt to Pixel 8', 'Sent file2.txt to Pixel 8']);
  });

  it('files that take their time are each told at once', () => {
    const { notices, shown } = setup();
    for (const n of [1, 2, 3]) {
      notices.add(received(n));
      assert.equal(shown.length, n);
      mock.timers.tick(TOGETHER_MS);
    }
    assert.equal(shown.length, 3);
  });

  it('what was sent, what arrived and each device are told apart', () => {
    const { notices, shown } = setup();
    for (const n of [1, 2, 3]) for (const notice of [received(n), sent(n), received(n, 'iPad')]) notices.add(notice);
    mock.timers.tick(TOGETHER_MS);
    assert.deepEqual(shown.map((s) => s.body), [
      'Pixel 8 sent photo1.jpg',
      'Sent file1.txt to Pixel 8',
      'iPad sent photo1.jpg',
      'Pixel 8 sent 2 more files',
      'Sent 2 more files to Pixel 8',
      'iPad sent 2 more files',
    ]);
  });
});

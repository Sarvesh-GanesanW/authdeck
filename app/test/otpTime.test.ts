import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { beatOf, codeShown, secondRows, secondsGone, STEP_MS, usedShare } from '../src/screens/deck/otpTime';

/** The first moment of a period of thirty seconds. */
const START = 1_790_000_010_000;
const END = START + 30_000;

describe('the countdown of a code', () => {
  it('stands still between two steps, and moves with every picture around a change', () => {
    assert.equal(beatOf(START + 10_010, [30]), START + 10_000);
    assert.equal(beatOf(START + 10_010 + STEP_MS, [30]), START + 10_000 + STEP_MS);
    for (const now of [END - 200, END - 16, END, END + 17, END + 480]) assert.equal(beatOf(now, [30]), now);
    // A code of another length changes at other moments, and those count as well.
    assert.equal(beatOf(START + 20_010, [30]), START + 20_000);
    assert.equal(beatOf(START + 20_010, [30, 20]), START + 20_010 - (START + 20_010) % STEP_MS);
    const twenty = Math.ceil(START / 20_000) * 20_000;
    assert.equal(beatOf(twenty + 33, [30, 20]), twenty + 33);
  });

  it('empties the ring evenly and fills it softly for the next code', () => {
    let before = usedShare(START + 1000, 30, false);
    for (let now = START + 1250; now < END; now += 250) {
      const share = usedShare(now, 30, false);
      assert.ok(share > before && share - before < 0.01, `${now - START} ms in`);
      before = share;
    }
    assert.ok(before > 0.99);
    // Right after the change it is as empty as it was, and then full within a third of a second.
    assert.ok(usedShare(END, 30, false) > 0.99);
    assert.ok(usedShare(END + 350, 30, false) < 0.02);
  });

  it('jumps once a second and never glides for whoever asked for less motion', () => {
    assert.equal(usedShare(END, 30, true), 0);
    assert.equal(usedShare(START + 1999, 30, true), 1 / 30);
    assert.equal(usedShare(START + 2000, 30, true), 2 / 30);
    for (const now of [END - 60, END, END + 60]) assert.equal(codeShown(now, 30, true), 1);
  });

  it('has a code gone when its time is over, never shown longer', () => {
    assert.equal(codeShown(END - 1000, 30, false), 1);
    assert.ok(codeShown(END - 20, 30, false) < 0.2);
    // The first tenth of a second belongs to nobody: the next code is being written.
    for (let ms = 0; ms <= 120; ms += 10) assert.equal(codeShown(END + ms, 30, false), 0, `${ms} ms after`);
    assert.equal(codeShown(END + 400, 30, false), 1);
  });

  it('has a row for every second, and shows the right one', () => {
    const rows = secondRows(30);
    assert.equal(rows.length, 30);
    assert.equal(rows[secondsGone(START, 30)], '30 s');
    assert.equal(rows[secondsGone(START + 999, 30)], '30 s');
    assert.equal(rows[secondsGone(START + 1000, 30)], '29 s');
    assert.equal(rows[secondsGone(END - 1, 30)], '1 s');
    assert.equal(rows[secondsGone(END, 30)], '30 s');
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { beatOf, changes, codeShown, secondRows, secondsGone, untilNext, usedShare } from '../src/screens/deck/otpTime';

/** The first moment of a period of thirty seconds. */
const START = 1_790_000_010_000;
const END = START + 30_000;
/** A step of the ring that a browser draws. */
const STEP_MS = 250;

describe('the countdown of a code', () => {
  it('stands still between two steps, and moves with every picture around a change', () => {
    assert.equal(beatOf(START + 10_010, [30], STEP_MS), START + 10_000);
    assert.equal(beatOf(START + 10_010 + STEP_MS, [30], STEP_MS), START + 10_000 + STEP_MS);
    for (const now of [END - 200, END - 16, END, END + 17, END + 480]) assert.equal(beatOf(now, [30], STEP_MS), now);
    // A code of another length changes at other moments, and those count as well.
    assert.equal(beatOf(START + 20_010, [30], STEP_MS), START + 20_000);
    assert.equal(beatOf(START + 20_010, [30, 20], STEP_MS), START + 20_010 - (START + 20_010) % STEP_MS);
    const twenty = Math.ceil(START / 20_000) * 20_000;
    assert.equal(beatOf(twenty + 33, [30, 20], STEP_MS), twenty + 33);
  });

  it('sleeps until there is something to draw, and wakes before every change', () => {
    for (const step of [250, 1000]) {
      for (let now = START; now < END; now += 37) {
        const next = now + untilNext(now, [30, 60], step);
        assert.ok(next > now && next - now <= step, `${now - START} ms in`);
        // Nothing is slept through: until then the picture is the same one.
        assert.ok(next % step === 0 || changes(next, [30, 60]));
        if (!changes(now, [30])) assert.ok(next <= END - 250);
      }
    }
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

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { roomAfter, rowStart, type PageRow } from '../src/screens/deck/pageRow';

const rowOf = (widths: number[], view: number): PageRow => ({ x: widths.map((_, i) => widths.slice(0, i).reduce((a, b) => a + b, 0)), w: widths, view });

describe('the row of pages', () => {
  it('does not move and gets no extra room while everything fits', () => {
    const row = rowOf([80, 60, 90], 300);
    assert.equal(roomAfter(row), 0);
    for (const i of [0, 1, 2]) assert.equal(rowStart(row, i), 0);
  });

  it('stops at the edge of a page with the current one in full sight, whatever the names are', () => {
    let seed = 7;
    const random = (from: number, to: number) => from + ((seed = (seed * 48271) % 2147483647) % (to - from));
    for (let round = 0; round < 400; round++) {
      const row = rowOf(Array.from({ length: random(1, 14) }, () => random(44, 260) + 0.25), random(120, 700));
      const all = row.x.at(-1)! + row.w.at(-1)!;
      const end = Math.max(0, all + roomAfter(row) - row.view);
      row.x.forEach((x, i) => {
        const at = rowStart(row, i);
        assert.ok(row.x.some((edge) => Math.abs(edge - at) < 0.6), `${at} is inside a name`);
        assert.ok(at <= end + 0.6, `${at} is further than the row goes, ${end}`);
        assert.ok(at <= x + 0.01 && (x + row.w[i]! <= at + row.view + 0.6 || Math.abs(at - x) < 0.6), 'the page is cut');
      });
    }
  });

  it('keeps the current page near the middle where the row allows', () => {
    const row = rowOf([100, 100, 100, 100, 100, 100, 100], 300);
    assert.deepEqual([0, 1, 2, 3, 6].map((i) => rowStart(row, i)), [0, 0, 100, 200, 400]);
  });

  it('knows nothing before it is measured', () => {
    assert.equal(rowStart({ x: [], w: [], view: 300 }, 2), 0);
    assert.equal(roomAfter({ x: [], w: [], view: 0 }), 0);
  });
});

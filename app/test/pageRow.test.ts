import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { leftEdges, roomAfter, rowStart, type PageRow } from '../src/screens/deck/pageRow';

const rowOf = (widths: number[], view: number): PageRow => ({ x: leftEdges(widths, 0), w: widths, all: widths.reduce((a, b) => a + b, 0), view });

describe('the row of pages', () => {
  it('counts where each page starts, also from rounded widths', () => {
    assert.deepEqual(leftEdges([80, 60, 90], 0), [0, 80, 140]);
    assert.deepEqual(leftEdges([80, 60, 90], 230), [0, 80, 140]);
    assert.deepEqual(leftEdges([80, 80, 80], 237), [0, 79, 158]);
  });

  it('takes a point too much for rounding, not for a row that does not fit', () => {
    const row = { x: [0, 94, 150, 230], w: [94, 56, 80, 86], all: 316, view: 315 };
    assert.equal(roomAfter(row), 0);
    assert.equal(rowStart(row, 3), 0);
  });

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
      const end = Math.max(0, row.all + roomAfter(row) - row.view);
      row.x.forEach((x, i) => {
        const at = rowStart(row, i);
        assert.ok(row.x.some((edge) => Math.abs(edge - at) < 1.1), `${at} is inside a name`);
        assert.ok(at <= end + 1.1, `${at} is further than the row goes, ${end}`);
        assert.ok(at <= x + 0.01 && (x + row.w[i]! <= at + row.view + 1.1 || Math.abs(at - x) < 1.1), 'the page is cut');
      });
    }
  });

  it('keeps the current page near the middle where the row allows', () => {
    const row = rowOf([100, 100, 100, 100, 100, 100, 100], 300);
    assert.deepEqual([0, 1, 2, 3, 6].map((i) => rowStart(row, i)), [0, 0, 100, 200, 400]);
  });

  it('knows nothing before it is measured', () => {
    assert.equal(rowStart({ x: [], w: [], all: 0, view: 300 }, 2), 0);
    assert.equal(roomAfter({ x: [], w: [], all: 0, view: 0 }), 0);
  });
});

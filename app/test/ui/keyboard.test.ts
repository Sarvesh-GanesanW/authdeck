/** Arrow keys between keys that lie in rows, and how large a key gets in the window of the computer deck. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fitGrid } from '../../src/lib/fit';
import { deskKey } from '../../src/screens/deck/grid';
import { type Box, nextInDirection } from '../../src/ui/direction';

/** Three rows of four keys, one place empty. */
const grid: Box[] = Array.from({ length: 12 }, (_, i) => ({ left: (i % 4) * 110, top: Math.floor(i / 4) * 90, width: 100, height: 80 })).filter((_, i) => i !== 5);
const go = (from: number, arrow: Parameters<typeof nextInDirection>[2]) => {
  const at = grid[from]!;
  const others = grid.filter((box) => box !== at);
  const to = nextInDirection(at, others, arrow);
  return to < 0 ? null : grid.indexOf(others[to]!);
};

describe('arrow keys', () => {
  it('go to the neighbour in the same row or column', () => {
    assert.equal(go(0, 'ArrowRight'), 1);
    assert.equal(go(1, 'ArrowLeft'), 0);
    assert.equal(go(0, 'ArrowDown'), 4);
    assert.equal(go(4, 'ArrowUp'), 0);
  });

  it('jump over an empty place instead of leaving the row', () => {
    assert.equal(go(4, 'ArrowRight'), 5);
    assert.deepEqual({ left: grid[5]!.left, top: grid[5]!.top }, { left: 220, top: 90 });
  });

  it('stay where they are at the edge', () => {
    assert.equal(go(0, 'ArrowUp'), null);
    assert.equal(go(0, 'ArrowLeft'), null);
    assert.equal(go(3, 'ArrowRight'), null);
    assert.equal(go(10, 'ArrowDown'), null);
  });
});

describe('keys in a window', () => {
  it('stop growing at their largest size', () => {
    const largest = deskKey(2500, 1350);
    const fit = fitGrid(12, 2500, 1350, 18, undefined, largest);
    assert.ok(fit.cellW <= largest.width && fit.cellH <= largest.height, `${fit.cellW} by ${fit.cellH}`);
    assert.ok(fit.cols >= 4 && fit.rows >= 2, `${fit.cols} by ${fit.rows}`);
  });

  it('grow a little on a full screen and never past it', () => {
    assert.deepEqual(deskKey(900, 600), { width: 232, height: 184 });
    assert.ok(deskKey(2560, 1400).width > 300);
    assert.deepEqual(deskKey(8000, 5000), deskKey(4000, 2500));
  });

  it('fill a small window as before', () => {
    const free = fitGrid(12, 330, 520, 10);
    const capped = fitGrid(12, 330, 520, 10, undefined, deskKey(330, 520));
    assert.equal(capped.cellW * capped.cols, free.cellW * free.cols);
  });
});

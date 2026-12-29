/// <reference types="node" />
// A row that has glided to a new place is drawn beside the view it was laid out in (Glide in ui/moves.tsx).
// On an iPhone the first file under "Finished" answered no touch after it had moved up.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { reachOf } from '../src/lib/reach';

const HEIGHT = 125;

/** How an iPhone looks for the row under a finger: first within the view around it (moved by `back`), then within the row (moved by `gone`). */
function finds(finger: number, back: number, gone: number): boolean {
  const reach = reachOf(-back) ?? { top: 0, bottom: 0 };
  const inPlace = finger - back;
  if (inPlace < -reach.top || inPlace >= HEIGHT + reach.bottom) return false;
  const inRow = inPlace - gone;
  return inRow >= 0 && inRow < HEIGHT;
}

describe('a row that glides to a new place', () => {
  it('answers a finger wherever it is drawn, all along the way', () => {
    for (const back of [250, 127, 30, 0, -30, -127, -250]) {
      for (let part = 0; part <= 1; part += 0.125) {
        const gone = -back * part;
        const top = back + gone;
        for (const at of [0, 1, HEIGHT / 2, HEIGHT - 1]) assert.ok(finds(top + at, back, gone), `moved by ${back}, ${part} of the way, ${at} dp into the row`);
        for (const at of [-1, HEIGHT]) assert.equal(finds(top + at, back, gone), false, 'only where it is drawn');
      }
    }
  });

  it('asks for no more room when it is where it was laid out', () => assert.equal(reachOf(0), undefined));

  it('leaves the touches in that room to whoever they are for', () => {
    const glide = readFileSync(join(__dirname, '..', 'src', 'ui', 'moves.tsx'), 'utf8').match(/export function Glide[^]*?\n}/)?.[0] ?? '';
    assert.match(glide, /<View ref=\{place\} pointerEvents="box-none" hitSlop=\{reachOf\(-back\)\}/);
  });
});

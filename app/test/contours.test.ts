import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FLAG, hatching, heightOf, LAND_BOX, LARGE_HILL, LITTLE_HILL, ring, SIGN_BOX, signHill, WAY, type Box } from '../src/ui/contours';
import { SIGNS } from '../src/ui/signs';

/** The points along a path of M, L, C and Z, as they are drawn. */
function along(d: string): [number, number][] {
  const points: [number, number][] = [];
  for (const [, command, rest] of d.matchAll(/([MLCZ])([^MLCZ]*)/g)) {
    const n = rest!.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (command !== 'C') for (let i = 0; i + 1 < n.length; i += 2) points.push([n[i]!, n[i + 1]!]);
    else
      for (let i = 0; i + 5 < n.length; i += 6) {
        const from = points.at(-1)!;
        const at = (t: number, k: number) => (1 - t) ** 3 * from[k]! + 3 * (1 - t) ** 2 * t * n[i + k]! + 3 * (1 - t) * t * t * n[i + 2 + k]! + t ** 3 * n[i + 4 + k]!;
        for (let t = 0.05; t < 1.01; t += 0.05) points.push([at(t, 0), at(t, 1)]);
      }
  }
  return points;
}

/** The least air between the lines and the edge of the box: below zero they are cut off. */
const air = (box: Box, d: string) => Math.min(...along(d).flatMap(([x, y]) => [x - box.x, y - box.y, box.x + box.w - x, box.y + box.h - y]));

describe('the drawings of hills', () => {
  it('stand free, with air around them', () => {
    const outer = [...LARGE_HILL, ...LITTLE_HILL].map(ring);
    for (const d of [...outer, hatching(LARGE_HILL[0]!, LARGE_HILL[1]!)]) assert.ok(air(LAND_BOX, d) >= 5, `${air(LAND_BOX, d)}`);
    // The way and the flag are written with other commands: their corners are enough.
    for (const [x, y] of [[14, 104], [132, 62], [95, 22]] as const) assert.ok(x > LAND_BOX.x + 5 && y > LAND_BOX.y + 5 && x < LAND_BOX.x + LAND_BOX.w && y < LAND_BOX.y + LAND_BOX.h);
    assert.ok(WAY.startsWith('M14 104') && FLAG.startsWith('M76 22h19'));
  });

  it('are whole under every sign', () => {
    const cut = Object.keys(SIGNS).flatMap((name) => {
      const rings = signHill(name);
      const least = Math.min(...rings.map((points) => air(SIGN_BOX, ring(points))), air(SIGN_BOX, hatching(rings[0]!, rings[1]!)));
      return least < 2.5 ? [`${name}: ${least.toFixed(1)}`] : [];
    });
    assert.deepEqual(cut, []);
  });

  it('are as high as their box asks for', () => {
    assert.equal(heightOf(LAND_BOX, LAND_BOX.w * 2), LAND_BOX.h * 2);
    assert.equal(heightOf(SIGN_BOX, 140), 120);
  });
});

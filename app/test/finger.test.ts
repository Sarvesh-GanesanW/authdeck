// The speed of a finger that lets go is checked against the way it went (lib/finger.ts).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AT_REST, follow, speedOf } from '../src/lib/finger';

const walked = (...points: number[]) => points.reduce(follow, AT_REST);

/** What Android makes of the last tenth of a second: a parabola through the points, and its slope at the end. */
function slope(points: { t: number; x: number }[]): number {
  const end = points.at(-1)!.t;
  const last = points.filter((p) => end - p.t <= 100).map((p) => ({ t: (p.t - end) / 1000, x: p.x }));
  const sum = (f: (p: { t: number; x: number }) => number) => last.reduce((a, p) => a + f(p), 0);
  const [n, t1, t2, t3, t4] = [last.length, sum((p) => p.t), sum((p) => p.t ** 2), sum((p) => p.t ** 3), sum((p) => p.t ** 4)];
  const [x0, x1, x2] = [sum((p) => p.x), sum((p) => p.x * p.t), sum((p) => p.x * p.t ** 2)];
  const det = (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return det(n, x0, t2, t1, x1, t3, t2, x2, t4) / det(n, t1, t2, t1, t2, t3, t2, t3, t4);
}

/** A hand that starts softly and stops softly: `far` dp in `ms`, seen 120 times a second. */
function softly(far: number, ms: number): { t: number; x: number }[] {
  const points = [];
  for (let t = 0; t <= ms; t += 1000 / 120) {
    const p = t / ms;
    points.push({ t, x: far * p ** 3 * (10 - 15 * p + 6 * p ** 2) });
  }
  return points;
}

describe('the speed of a finger that lets go', () => {
  it('counts when it goes the way the finger went', () => {
    assert.equal(speedOf(900, walked(20, 80, 160)), 900);
    assert.equal(speedOf(-900, walked(-20, -80, -160)), -900);
  });

  it('is nothing when it points back although the finger never turned', () => {
    assert.equal(speedOf(-300, walked(20, 80, 160)), 0);
    assert.equal(speedOf(300, walked(-20, -80, -160)), 0);
  });

  it('is so for a slow pull that ends softly, for which Android names a speed backwards', () => {
    const pull = softly(230, 400);
    const named = slope(pull);
    assert.ok(named < -50, `Android would say ${Math.round(named)}`);
    assert.equal(speedOf(named, pull.map((p) => p.x).reduce(follow, AT_REST)), 0);
  });

  it('counts when the finger has really turned round, also a second time', () => {
    const back = walked(40, 120, 90);
    assert.equal(speedOf(-700, back), -700);
    assert.equal(speedOf(700, back), 0);
    assert.equal(speedOf(700, follow(back, 110)), 700);
  });

  it('does not take a trembling finger for one that turned', () => {
    const trembled = walked(40, 120, 117, 115);
    assert.equal(speedOf(-200, trembled), 0);
    assert.equal(speedOf(200, trembled), 200);
  });

  it('is never faster than a hand', () => {
    assert.equal(speedOf(6_169_045, walked(50, 200)), 8000);
    assert.equal(speedOf(-6_169_045, walked(-50, -200)), -8000);
  });

  it('is taken as it comes from a finger nobody saw moving', () => {
    assert.equal(speedOf(500, AT_REST), 500);
    assert.equal(speedOf(-500, walked(0)), -500);
  });
});

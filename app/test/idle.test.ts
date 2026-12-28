// At the start the vault is checked only once the first page can be seen (lib/idle.ts onceShown).
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { onceShown } from '../src/lib/idle';

const world = globalThis as { requestAnimationFrame?: (draw: (now: number) => void) => number };
const real = world.requestAnimationFrame;

describe('what waits until the first page can be seen', () => {
  let asked: ((now: number) => void)[] = [];
  const picture = async () => {
    const draws = asked;
    asked = [];
    for (const draw of draws) draw(0);
    await Promise.resolve();
  };

  beforeEach(() => {
    asked = [];
    world.requestAnimationFrame = (draw) => asked.push(draw);
    mock.timers.enable({ apis: ['setTimeout'] });
  });
  afterEach(() => {
    mock.timers.reset();
    world.requestAnimationFrame = real;
  });

  it('goes on after three pictures and asks for no more', async () => {
    let went = 0;
    void onceShown(3000).then(() => went++);
    await picture();
    await picture();
    assert.equal(went, 0);
    await picture();
    assert.equal(went, 1);
    assert.equal(asked.length, 0);
  });

  it('goes on after a while when nothing is drawn, as with an app out of sight', async () => {
    let went = 0;
    void onceShown(3000).then(() => went++);
    mock.timers.tick(2999);
    await Promise.resolve();
    assert.equal(went, 0);
    mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(went, 1);
  });

  it('waits for nothing where no pictures are drawn at all', async () => {
    world.requestAnimationFrame = undefined;
    await onceShown(3000);
  });
});

// A new window of the app waits until the old one is gone (ui/onlyWindow.ts).
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { OneAtATime } from '../src/lib/oneAtATime';

describe('one at a time', () => {
  let seen: string[] = [];
  let door = new OneAtATime(3000);
  const enter = (who: string) => door.enter(() => seen.push(who));

  beforeEach(() => {
    seen = [];
    door = new OneAtATime(3000);
    mock.timers.enable({ apis: ['setTimeout'] });
  });
  afterEach(() => mock.timers.reset());

  it('lets the first one in at once', () => {
    assert.equal(door.free, true);
    enter('first');
    assert.deepEqual(seen, ['first']);
    assert.equal(door.free, false);
  });

  it('lets the next one in when the one before has gone, in the order they came', () => {
    const firstGoes = enter('first');
    const secondGoes = enter('second');
    enter('third');
    assert.deepEqual(seen, ['first']);
    firstGoes();
    assert.deepEqual(seen, ['first', 'second']);
    secondGoes();
    assert.deepEqual(seen, ['first', 'second', 'third']);
  });

  it('is free again when nobody waits', () => {
    enter('first')();
    assert.equal(door.free, true);
    enter('second');
    assert.deepEqual(seen, ['first', 'second']);
  });

  it('forgets one that goes before its turn', () => {
    const firstGoes = enter('first');
    enter('second')();
    firstGoes();
    mock.timers.tick(10_000);
    assert.deepEqual(seen, ['first']);
    assert.equal(door.free, true);
  });

  it('lets somebody in after a while also when the one before never goes', () => {
    const firstGoes = enter('first');
    const secondGoes = enter('second');
    mock.timers.tick(2999);
    assert.deepEqual(seen, ['first']);
    mock.timers.tick(1);
    assert.deepEqual(seen, ['first', 'second']);
    // Should it go after all, the second one is still there.
    firstGoes();
    assert.equal(door.free, false);
    enter('third');
    secondGoes();
    assert.deepEqual(seen, ['first', 'second', 'third']);
  });
});

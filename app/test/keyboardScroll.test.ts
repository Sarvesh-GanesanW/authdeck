import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { KeyboardScrollMemory, sheetRoom } from '../src/ui/keyboardScroll';

describe('a secure sheet’s scroll around the keyboard', () => {
  it('goes back to where the body was before the keyboard came up', () => {
    const memory = new KeyboardScrollMemory();
    assert.equal(memory.overlapChanged(320, 0), null);
    // Scrolled to the focused field, then to the next one while the keyboard stayed up.
    assert.equal(memory.overlapChanged(340, 140), null);
    assert.deepEqual(memory.overlapChanged(0, 260), { restoreTo: 0 });
  });

  it('keeps a body that was already scrolled where it was', () => {
    const memory = new KeyboardScrollMemory();
    memory.overlapChanged(300, 90);
    assert.deepEqual(memory.overlapChanged(0, 400), { restoreTo: 90 });
  });

  it('does nothing when the keyboard was never up, and starts over each time', () => {
    const memory = new KeyboardScrollMemory();
    assert.equal(memory.overlapChanged(0, 50), null);
    memory.overlapChanged(300, 10);
    memory.overlapChanged(0, 200);
    assert.equal(memory.overlapChanged(0, 200), null);
    memory.overlapChanged(300, 30);
    assert.deepEqual(memory.overlapChanged(0, 120), { restoreTo: 30 });
  });
});

describe('a body that becomes lower while someone types', () => {
  it('has to bring the field back into view', () => {
    const memory = new KeyboardScrollMemory();
    assert.equal(memory.heightChanged(400), false);
    memory.overlapChanged(300, 0);
    // A row with words to choose from comes, a second one, and both go again.
    assert.equal(memory.heightChanged(342), true);
    assert.equal(memory.heightChanged(288), true);
    assert.equal(memory.heightChanged(400), false);
  });

  it('is nothing to care about without the keyboard, nor is a rounded half pixel', () => {
    const memory = new KeyboardScrollMemory();
    memory.heightChanged(400);
    assert.equal(memory.heightChanged(300), false);
    memory.overlapChanged(300, 0);
    assert.equal(memory.heightChanged(299.5), false);
    memory.overlapChanged(0, 0);
    assert.equal(memory.heightChanged(200), false);
  });
});

describe('the room a sheet makes for the keyboard', () => {
  // A small and a big iPhone, with the keyboard of each: what the sheet may have, and what the keyboard takes of it.
  const phones = [
    { tallest: 623, covered: 216 },
    { tallest: 623, covered: 260 },
    { tallest: 870, covered: 301 },
  ];
  const heights = [140, 300, 400, 407, 540.5, 623, 870, 1200];

  it('ends what can be used right above the keyboard, and keeps the upper edge on the screen', () => {
    for (const phone of phones) {
      for (const stood of heights) {
        for (const early of [true, false]) {
          const { most, lift, blank, over } = sheetRoom({ ...phone, stood, early });
          assert.ok(Math.abs(lift + blank + over - phone.covered) < 1e-6);
          assert.ok(lift >= 0 && lift + Math.min(stood, most) <= phone.tallest + 1e-6);
        }
      }
    }
  });

  it('lays nothing out anew on a phone that says early that the keyboard comes', () => {
    for (const phone of phones) {
      for (const stood of heights) {
        const { most, blank, over } = sheetRoom({ ...phone, stood, early: true });
        assert.equal(blank, 0);
        // Only a sheet that is too tall has something behind the keyboard, and it stays as tall as it was.
        if (over > 0) assert.ok(Math.abs(most - Math.min(stood, phone.tallest)) < 1e-6);
      }
    }
  });

  it('is the whole room while there is no keyboard', () => {
    for (const early of [true, false]) assert.deepEqual(sheetRoom({ tallest: 623, covered: 0, stood: 540, early }), { most: 623, lift: 0, blank: 0, over: 0 });
  });
});

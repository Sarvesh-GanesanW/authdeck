import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { KeyboardScrollMemory, scrollToFollow, scrollToShow, sheetRoom } from '../src/ui/keyboardScroll';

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

describe('a field that is brought into sight', () => {
  const room = { top: 100, bottom: 300 };
  it('stands in the room with a little space around it, and moves no more once it does', () => {
    assert.equal(scrollToShow(room, { top: 290, bottom: 338 }), 54);
    assert.equal(scrollToShow(room, { top: 236, bottom: 284 }), 0);
    assert.equal(scrollToShow(room, { top: 60, bottom: 108 }), -56);
    assert.equal(scrollToShow(room, { top: 116, bottom: 164 }), 0);
    assert.equal(scrollToShow(room, { top: 180, bottom: 228 }, 200), 0);
  });

  it('shows the lines that were touched when it has more of them than there is room for', () => {
    const field = { top: 250, bottom: 560 };
    const shown = (touched: number) => {
      const by = scrollToShow(room, field, touched);
      return touched - by > room.top && touched - by < room.bottom;
    };
    for (const touched of [252, 270, 299, 400, 520, 558]) assert.ok(shown(touched), `touched at ${touched}`);
    // A finger that came down elsewhere: the beginning, or the end if that is nearer.
    assert.ok(field.top - scrollToShow(room, field, 20) >= room.top);
    assert.ok(field.bottom - scrollToShow(room, field, 700) <= room.bottom);
  });

  it('does not go to and fro where there is hardly room for it', () => {
    // An account on the small iPhone on its side: 69 dp above the keyboard for a field of 48.
    const low = { top: 88, bottom: 157 };
    const by = scrollToShow(low, { top: 147, bottom: 195 }, 170);
    assert.equal(by, 54);
    assert.equal(scrollToShow(low, { top: 147 - by, bottom: 195 - by }, 170 - by), 0);
  });

  it('is followed when what is typed makes it longer or shorter', () => {
    const memory = new KeyboardScrollMemory();
    assert.equal(memory.typing, false);
    memory.overlapChanged(260, 0);
    assert.equal(memory.typing, true);
    memory.fieldChanged(110);
    assert.equal(memory.fieldChanged(110), 0);
    assert.equal(memory.fieldChanged(131), 21);
    assert.equal(memory.fieldChanged(110), -21);
    // There is still room under it for a new line, and then no more.
    assert.equal(scrollToFollow(room, { top: 120, bottom: 251 }, 21), 0);
    assert.equal(scrollToFollow(room, { top: 120, bottom: 294 }, 21), 10);
    // A line in the middle of a long text: the body goes on by as much as came in, and back by as much as went.
    assert.equal(scrollToFollow(room, { top: -80, bottom: 480 }, 21), 21);
    assert.equal(scrollToFollow(room, { top: -80, bottom: 480 }, -21), -21);
    // Nearly all of it is taken away at once: its beginning comes back into sight.
    assert.equal(scrollToFollow(room, { top: -190, bottom: -80 }, -300), -306 + 6);
    assert.equal(scrollToFollow(room, { top: -190, bottom: -80 }, -400), -306);
    assert.equal(scrollToFollow(room, { top: 120, bottom: 230 }, -300), 0);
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
  // The head of a sheet with a title and a line under it, and two rows of buttons.
  const parts = { head: 80, foot: 144, bar: 0 };

  it('ends what can be used right above the keyboard, and keeps the upper edge on the screen', () => {
    for (const phone of phones) {
      for (const stood of heights) {
        for (const early of [true, false]) {
          const { most, lift, blank, over } = sheetRoom({ ...phone, ...parts, stood, early });
          assert.ok(Math.abs(lift + blank + over - phone.covered) < 1e-6);
          assert.ok(lift >= 0 && lift + Math.min(stood, most) <= phone.tallest + 1e-6);
        }
      }
    }
  });

  it('lays nothing out anew on a phone that says early that the keyboard comes', () => {
    for (const phone of phones) {
      for (const stood of heights) {
        const { most, blank, over, rise, hidden } = sheetRoom({ ...phone, ...parts, stood, early: true });
        assert.equal(blank, 0);
        // The buttons stand on the keyboard, and nothing of the body between them and it.
        assert.equal(rise, over);
        assert.equal(hidden, over);
        // Only a sheet that is too tall has something behind the keyboard, and it stays as tall as it was.
        if (over > 0) assert.ok(Math.abs(most - Math.min(stood, phone.tallest)) < 1e-6);
      }
    }
  });

  it('leaves the buttons behind the keyboard where a field would have no room beside them', () => {
    // The small iPhone on its side: 161 dp above the keyboard, for a head of 53 and two rows of buttons.
    const small = { tallest: 367, covered: 206, stood: 367, head: 53, bar: 0, early: true };
    const { over, rise, hidden } = sheetRoom({ ...small, foot: 144 });
    assert.equal(over, 206);
    assert.equal(rise, 0);
    // The body ends above the buttons: only what is above them is out of sight.
    assert.equal(hidden, 62);
    // Without buttons there is room for the field.
    assert.equal(sheetRoom({ ...small, foot: 0 }).hidden, 206);
    // The big iPhone on its side, 440 dp high: its keyboard is 225 dp high and covers the 21 of the home bar as well.
    // The body, which ends at 440 - 153, is out of sight from 440 - 225 on.
    assert.equal(sheetRoom({ tallest: 432, covered: 204, stood: 432, head: 66, foot: 153, bar: 21, early: true }).hidden, 72);
  });

  it('is the whole room while there is no keyboard', () => {
    for (const early of [true, false]) {
      assert.deepEqual(sheetRoom({ tallest: 623, covered: 0, stood: 540, ...parts, early }), { most: 623, lift: 0, blank: 0, over: 0, rise: 0, hidden: 0 });
    }
  });
});

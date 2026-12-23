/** The deck window's frame on each system, how it follows the colours of the page, and the menu of its fields. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deckFrame, paintDeckFrame, type TitleBarOverlay } from '../src/main/deck/deckFrame.ts';
import { textMenuItems } from '../src/main/deck/textMenu.ts';
import { DECK_BAR_HEIGHT, WINDOW_LOOK } from '../src/shared/windowLook.ts';

const { light, dark, tide } = WINDOW_LOOK;

function fakeWindow(destroyed = false) {
  const grounds: string[] = [];
  const overlays: TitleBarOverlay[] = [];
  return { grounds, overlays, isDestroyed: () => destroyed, setBackgroundColor: (c: string) => void grounds.push(c), setTitleBarOverlay: (o: TitleBarOverlay) => void overlays.push(o) };
}

describe("the frame of the deck's window", () => {
  it('lies on the paper of the deck on Windows, with buttons in its ink', () => {
    assert.deepEqual(deckFrame('windows', dark), { titleBarStyle: 'hidden', titleBarOverlay: { color: dark.paper, symbolColor: dark.ink, height: DECK_BAR_HEIGHT } });
  });

  it('puts the buttons of a Mac in the middle of the row', () => {
    const { titleBarOverlay, trafficLightPosition } = deckFrame('macos', light);
    assert.equal(titleBarOverlay!.height, DECK_BAR_HEIGHT);
    assert.equal(trafficLightPosition!.y * 2 + 14, DECK_BAR_HEIGHT);
  });

  it('keeps the frame of the window manager on Linux', () => {
    assert.deepEqual(deckFrame('linux', light), {});
  });

  it('follows the colours a person picks in the deck', () => {
    const window = fakeWindow();
    paintDeckFrame(window, 'windows', '#deebf0');
    paintDeckFrame(window, 'windows', '#0F1713');
    assert.deepEqual(window.grounds, [tide.paper, dark.paper]);
    assert.deepEqual(window.overlays.map((o) => [o.color, o.symbolColor]), [[tide.paper, tide.ink], [dark.paper, dark.ink]]);
  });

  it('paints only the ground where the system draws no buttons over it', () => {
    for (const platform of ['macos', 'linux'] as const) {
      const window = fakeWindow();
      paintDeckFrame(window, platform, tide.paper);
      assert.deepEqual([window.grounds, window.overlays], [[tide.paper], []]);
    }
  });

  it('takes no colour that is not one of the app, and leaves a closed window alone', () => {
    const window = fakeWindow();
    for (const paper of ['#ff00ff', '', null]) paintDeckFrame(window, 'windows', paper);
    const closed = fakeWindow(true);
    paintDeckFrame(closed, 'windows', tide.paper);
    assert.deepEqual([window.grounds, window.overlays, closed.grounds, closed.overlays], [[], [], [], []]);
  });
});

describe('the menu of a field in the deck', () => {
  const flags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
  it('cuts, copies and pastes', () => {
    assert.deepEqual(textMenuItems({ isEditable: true, editFlags: flags }, false).map((i) => i.role ?? i.type), ['cut', 'copy', 'paste', 'separator', 'selectAll']);
  });
  it('greys out what the browser says is not possible, as copying a passcode', () => {
    const items = textMenuItems({ isEditable: true, editFlags: { ...flags, canCut: false, canCopy: false } }, true);
    assert.deepEqual(items.filter((i) => i.enabled === false).map((i) => i.label), ['Cut', 'Copy']);
  });
  it('stays away outside of a field', () => {
    assert.deepEqual(textMenuItems({ isEditable: false, editFlags: flags }, false), []);
  });
});

/** The room the system's window buttons take from the row at the top of the computer deck. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { barOf, type WindowControls } from '../src/ui/windowControls.ts';

const controls = (visible: boolean, x: number, width: number, height: number) => Object.assign(new EventTarget(), { visible, getTitlebarAreaRect: () => ({ x, width, height }) }) as WindowControls;
const none = { height: 0, left: 0, right: 0 };

describe('the row with the window buttons', () => {
  it('leaves room on the right on Windows', () => {
    assert.deepEqual(barOf(controls(true, 0, 886, 36), 1024), { height: 36, left: 0, right: 138 });
  });
  it('leaves room on the left on a Mac', () => {
    assert.deepEqual(barOf(controls(true, 76, 948, 36), 1024), { height: 36, left: 76, right: 0 });
  });
  it('is gone in full screen and where the window has a frame', () => {
    assert.deepEqual(barOf(controls(false, 0, 1024, 36), 1024), none);
    assert.deepEqual(barOf(controls(true, 0, 0, 0), 1024), none);
  });
  it('never takes less than nothing while the window changes its size', () => {
    assert.deepEqual(barOf(controls(true, 0, 1024.4, 36), 1000), { height: 36, left: 0, right: 0 });
  });
});

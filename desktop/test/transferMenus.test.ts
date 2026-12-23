/** The tray's Send Files entries, the settings menu, and the throttle that paces progress redraws. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { settingsMenuItems } from '../src/main/settingsMenu.ts';
import { Throttle, type Timers } from '../src/main/throttle.ts';
import { sendFilesLabel, sendFilesTrayItems } from '../src/main/trayTransfers.ts';

describe('tray', () => {
  it('one "Send Files to <device>…" per device that can receive, in title case on macOS only', () => {
    const sent: string[] = [];
    const receivers = [
      { deviceId: 'pixel', deviceName: 'Pixel 8', connected: true },
      { deviceId: 'ipad', deviceName: 'iPad mini', connected: false },
    ];
    const mac = sendFilesTrayItems(receivers, true, (id) => sent.push(id));
    assert.deepEqual(mac.map((item) => item.label), ['Send Files to Pixel 8…', 'Send Files to iPad mini…']);
    assert.deepEqual(sendFilesTrayItems(receivers, false, () => {}).map((item) => item.label), ['Send files to Pixel 8…', 'Send files to iPad mini…']);
    (mac[1]!.click as () => void)();
    assert.deepEqual(sent, ['ipad']);
    assert.deepEqual(sendFilesTrayItems([], true, () => {}), [], 'none with no device that can receive');
    assert.equal(sendFilesLabel('Pixel 8', false), 'Send files to Pixel 8…');
  });
});

describe('settings menu', () => {
  it('shows the receive folder shortened, the full path as the tooltip, and a way to change it', () => {
    let chosen = 0;
    const items = settingsMenuItems({ short: '~/Downloads/AuthDeck', full: '/Users/ada/Downloads/AuthDeck' }, true, { chooseReceiveDir: () => chosen++ });
    assert.deepEqual(items.map((item) => [item.label, item.enabled ?? true]), [['Save Received Files To', false], ['~/Downloads/AuthDeck', false], ['Choose Another Folder…', true]]);
    assert.equal(items[1]!.toolTip, '/Users/ada/Downloads/AuthDeck');
    (items[2]!.click as () => void)();
    assert.equal(chosen, 1);
    assert.equal(settingsMenuItems({ short: 'x', full: 'x' }, false, { chooseReceiveDir: () => {} })[2]!.label, 'Choose another folder…');
  });
});

describe('Throttle', () => {
  function fakeTimers() {
    let now = 0;
    const pending: { at: number; run: () => void }[] = [];
    const timers: Timers = {
      set: (run, ms) => {
        const entry = { at: now + ms, run };
        pending.push(entry);
        return entry;
      },
      clear: (handle) => void pending.splice(pending.indexOf(handle as (typeof pending)[number]), 1),
      now: () => now,
    };
    const advance = (ms: number) => {
      now += ms;
      for (const entry of pending.filter((p) => p.at <= now)) {
        pending.splice(pending.indexOf(entry), 1);
        entry.run();
      }
    };
    return { timers, advance, pending };
  }

  it('runs at once, then folds a burst into one run at the end of the interval', () => {
    const clock = fakeTimers();
    let runs = 0;
    const throttle = new Throttle(() => runs++, 250, clock.timers);
    throttle.request();
    assert.equal(runs, 1);
    for (let i = 0; i < 20; i++) throttle.request();
    assert.equal(runs, 1);
    clock.advance(250);
    assert.equal(runs, 2);
    clock.advance(1000);
    throttle.request();
    assert.equal(runs, 3);
  });

  it('a full publish meanwhile cancels the pending run', () => {
    const clock = fakeTimers();
    let runs = 0;
    const throttle = new Throttle(() => runs++, 250, clock.timers);
    throttle.request();
    throttle.request();
    throttle.ranAnyway();
    clock.advance(500);
    assert.equal(runs, 1);
    assert.equal(clock.pending.length, 0);
  });
});

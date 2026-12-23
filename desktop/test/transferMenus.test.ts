/** The tray's Send Files entries, the settings menu, and the throttle that paces progress redraws. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { settingsMenuItems } from '../src/main/settingsMenu.ts';
import { Throttle, type Timers } from '../src/main/throttle.ts';
import { escapeMenuLabel, sendFilesLabel, sendFilesTrayItems } from '../src/main/trayTransfers.ts';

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

  it('escapes & as && in menu labels on non-macOS only', () => {
    assert.equal(escapeMenuLabel('R&D & Ops', false), 'R&&D && Ops');
    assert.equal(escapeMenuLabel('R&D & Ops', true), 'R&D & Ops');
    assert.equal(sendFilesLabel('Tom & Jerry', false), 'Send files to Tom && Jerry…');
    assert.equal(sendFilesLabel('Tom & Jerry', true), 'Send Files to Tom & Jerry…');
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

  it('ends the program too where a tray may be missing', () => {
    let ended = 0;
    const items = settingsMenuItems({ short: 'x', full: 'x' }, false, { chooseReceiveDir: () => {}, quit: () => ended++ });
    assert.deepEqual(items.slice(3).map((item) => item.label ?? item.type), ['separator', 'Quit AuthDeck Agent']);
    (items[4]!.click as () => void)();
    assert.equal(ended, 1);
  });

  it('escapes & in the folder label on Windows and Linux while keeping the tooltip raw', () => {
    const nonMac = settingsMenuItems({ short: '~\\R&D\\Files', full: 'C:\\Users\\Ada\\R&D\\Files' }, false, { chooseReceiveDir: () => {} });
    assert.equal(nonMac[1]!.label, '~\\R&&D\\Files');
    assert.equal(nonMac[1]!.toolTip, 'C:\\Users\\Ada\\R&D\\Files');
    const mac = settingsMenuItems({ short: '~/R&D/Files', full: '/Users/ada/R&D/Files' }, true, { chooseReceiveDir: () => {} });
    assert.equal(mac[1]!.label, '~/R&D/Files');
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

  it('clamps wait to intervalMs when the clock jumps backwards', () => {
    let now = 10_000;
    const scheduled: { ms: number; run: () => void }[] = [];
    const timers: Timers = {
      set: (run, ms) => {
        const entry = { ms, run };
        scheduled.push(entry);
        return entry;
      },
      clear: (handle) => {
        const idx = scheduled.indexOf(handle as (typeof scheduled)[number]);
        if (idx >= 0) scheduled.splice(idx, 1);
      },
      now: () => now,
    };
    let runs = 0;
    const throttle = new Throttle(() => runs++, 250, timers);
    throttle.request();
    assert.equal(runs, 1);
    // Simulate a 1-hour backward wall-clock jump.
    now -= 3_600_000;
    throttle.request();
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0]!.ms, 250, 'wait must be clamped to intervalMs');
    scheduled.shift()!.run();
    assert.equal(runs, 2);
  });

  it('uses monotonic performance.now() by default (unaffected by Date.now jumping backwards)', async () => {
    const originalDateNow = Date.now;
    let fakeWallClock = 1_700_000_000_000;
    Date.now = () => fakeWallClock;
    try {
      let runs = 0;
      const throttle = new Throttle(() => runs++, 25);
      throttle.request();
      assert.equal(runs, 1);
      // Step wall clock back by an hour; default monotonic clock should still fire in ~25ms.
      fakeWallClock -= 3_600_000;
      throttle.request();
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(runs, 2);
    } finally {
      Date.now = originalDateNow;
    }
  });
});

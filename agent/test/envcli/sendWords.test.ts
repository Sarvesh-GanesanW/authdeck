/** How `authdeck send` words progress and results, and how transfer numbers read everywhere. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { exitCodeFor, resultLine, statusWords } from '../../src/envcli/commands/send';
import type { SendFileProgress } from '../../src/envSocketContract';
import { formatBytes, formatRate, percentDone, timeLeftWords } from '../../src/transfer/progressWords';

const file = (extra: Partial<SendFileProgress> = {}): SendFileProgress => ({ index: 0, name: 'photo.jpg', size: 29_100_000, state: 'sending', bytesDone: 12_300_000, bytesPerSecond: 48_200_000, ...extra });

describe('transfer numbers', () => {
  it('sizes and speeds in decimal units, three digits at most', () => {
    assert.deepEqual([0, 999, 1000, 4_200_000, 12_345_678, 482_000_000, 1_070_000_000].map(formatBytes), ['0 B', '999 B', '1.00 KB', '4.20 MB', '12.3 MB', '482 MB', '1.07 GB']);
    assert.equal(formatRate(48_200_000), '48.2 MB/s');
  });

  it('time left as m:ss, then minutes, then hours; unknown without a speed', () => {
    assert.equal(timeLeftWords(100, 0), null);
    assert.equal(timeLeftWords(42_000_000, 1_000_000), '0:42 left');
    assert.equal(timeLeftWords(720_000_000, 1_000_000), '12 min left');
    assert.equal(timeLeftWords(3_900_000_000, 1_000_000), '1 h 5 min left');
  });

  it('percent never says 100 before the last byte', () => {
    assert.equal(percentDone(999, 1000), 99);
    assert.equal(percentDone(1000, 1000), 100);
    assert.equal(percentDone(0, 0), 100);
  });
});

describe('authdeck send words', () => {
  it('the status line: what it waits for, or the numbers while it moves', () => {
    assert.equal(statusWords({ stage: 'sending', device: 'Pixel 8', connected: true, file: file({ state: 'waiting' }) }), 'Waiting for Pixel 8 to take photo.jpg…');
    assert.equal(statusWords({ stage: 'sending', device: 'Pixel 8', connected: false, file: file({ state: 'waiting' }) }), 'Waiting for Pixel 8 to connect, to send photo.jpg…');
    assert.equal(statusWords({ stage: 'sending', device: 'Pixel 8', connected: true, file: file() }), 'photo.jpg  42% · 12.3 MB of 29.1 MB · 48.2 MB/s · 0:01 left');
  });

  it('a name from the device or the agent cannot move the cursor', () => {
    assert.equal(resultLine(file({ name: 'a\x1b[2Jb.txt', state: 'done' }), 'Pixel 8').text, '✔ Sent a [2Jb.txt to Pixel 8 (29.1 MB).');
  });

  it('exit codes: declined beats not taken beats done', () => {
    assert.equal(exitCodeFor([file({ state: 'done' })]), 0);
    assert.equal(exitCodeFor([file({ state: 'done' }), file({ state: 'expired' })]), 75);
    assert.equal(exitCodeFor([file({ state: 'cancelled' }), file({ state: 'declined' })]), 77);
  });
});

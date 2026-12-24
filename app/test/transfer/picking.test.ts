/**
 * Choosing photos, videos and files (src/transfer/picking.ts): the screen knows when the phone copies
 * what was chosen, the person can give up on it, and nothing that was chosen is lost or sent by mistake.
 */
import '../native';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';

import type { OutgoingFile, TransferNotice } from '../../src/transfer/controller';
import { dropCopies } from '../../src/transfer/phoneFiles';
import type { PickedFiles } from '../../src/transfer/pickers';
import { Picking } from '../../src/transfer/picking';
import { settle } from './harness';

const { Paths } = require('expo-file-system') as { Paths: { cache: { path: string } } };

const photo = (n: number): OutgoingFile => ({ uri: `file:///cache/ImagePicker/${n}.jpg`, name: `photo ${n}.jpg`, size: n });
const picked = (...files: OutgoingFile[]): PickedFiles => ({ files, unreadable: [] });

/** A picker that ends when the test says so. */
function pickerOf() {
  let end!: { resolve: (files: PickedFiles) => void; reject: (err: Error) => void };
  const result = new Promise<PickedFiles>((resolve, reject) => (end = { resolve, reject }));
  return { open: () => result, ...end };
}

let sent: OutgoingFile[][];
let dropped: OutgoingFile[];
let notices: TransferNotice[];
let leftBehind: PickedFiles | null;
let picking: Picking;
const state = () => picking.store.getState().state;

function start(hidesTheApp: boolean) {
  [sent, dropped, notices, leftBehind] = [[], [], [], null];
  picking = new Picking({
    hidesTheApp: () => hidesTheApp,
    send: async (files) => void sent.push([...files]),
    drop: (files) => void dropped.push(...files),
    leftBehind: async () => leftBehind,
    say: (notice) => void notices.push(notice),
  });
}

describe('choosing photos and videos', () => {
  beforeEach(() => start(true));

  it('says that they are being copied from the return to the app until they are here', async () => {
    const picker = pickerOf();
    const choosing = picking.choose(picker.open);
    assert.equal(state(), 'choosing');
    picking.cameToFront();
    assert.equal(state(), 'getting-ready');
    picker.resolve(picked(photo(1), photo(2)));
    await choosing;
    assert.equal(state(), 'idle');
    assert.deepEqual(sent, [[photo(1), photo(2)]]);
    assert.deepEqual([notices, dropped], [[], []]);
  });

  it('says so from the start on an iPhone, which does not tell when its picker closes', async () => {
    start(false);
    const picker = pickerOf();
    const choosing = picking.choose(picker.open);
    assert.equal(state(), 'getting-ready');
    picker.resolve(picked());
    await choosing;
    assert.equal(state(), 'idle');
  });

  it('sends nothing after Cancel, throws the copies away, and takes the next choice once the phone is through', async () => {
    const [first, second] = [pickerOf(), pickerOf()];
    const choosing = picking.choose(first.open);
    picking.cameToFront();
    picking.stop();
    assert.equal(state(), 'stopping');
    // The phone can't break off its copying, and would answer a second picker with nothing.
    let opened = 0;
    await picking.choose(() => (opened++, second.open()));
    assert.equal(opened, 0);
    picking.cameToFront();
    assert.equal(state(), 'stopping');

    first.resolve(picked(photo(1)));
    await choosing;
    assert.equal(state(), 'idle');
    assert.deepEqual([sent, dropped, notices], [[], [photo(1)], []]);

    second.resolve(picked(photo(2)));
    await picking.choose(second.open);
    assert.deepEqual(sent, [[photo(2)]]);
  });

  it('says that nothing was sent when the phone could not copy one, and that the picker did not open when it did not', async () => {
    const [copying, closed] = [pickerOf(), pickerOf()];
    const choosing = picking.choose(copying.open);
    picking.cameToFront();
    copying.reject(new Error("Failed to write a file 'file:///cache/ImagePicker/1.jpg'"));
    await choosing;
    closed.reject(new Error('no such activity'));
    await picking.choose(closed.open);
    assert.deepEqual(notices.map((n) => [n.tone, n.title]), [['fail', 'Nothing was sent'], ['fail', "Couldn't open the picker"]]);
    assert.doesNotMatch(notices[0]!.detail!, /file:/);
    assert.equal(state(), 'idle');

    // Given up on: how it ends is nobody's concern any more.
    const given = pickerOf();
    const stopped = picking.choose(given.open);
    picking.cameToFront();
    picking.stop();
    given.reject(new Error('cancelled'));
    await stopped;
    assert.equal(notices.length, 2);
  });

  it('names what could not be read, and sends the rest', async () => {
    const picker = pickerOf();
    picker.resolve({ files: [photo(1)], unreadable: ['a.heic'] });
    await picking.choose(picker.open);
    assert.deepEqual(sent, [[photo(1)]]);
    assert.equal(notices[0]!.title, "AuthDeck couldn't read a.heic");
  });

  it('a send that fails is told, and the next choice is open', async () => {
    const picker = pickerOf();
    picker.resolve(picked(photo(1)));
    picking['deps'].send = async () => {
      throw new Error('the list is broken');
    };
    await picking.choose(picker.open);
    assert.deepEqual(notices.map((n) => [n.title, n.detail]), [["Couldn't send them", 'the list is broken']]);
    assert.equal(state(), 'idle');
  });
});

describe('what was chosen while Android ended AuthDeck', () => {
  beforeEach(() => start(true));

  it('is sent when the app starts again', async () => {
    leftBehind = picked(photo(1));
    await picking.takeLeftBehind();
    assert.deepEqual(sent, [[photo(1)]]);
    leftBehind = null;
    await picking.takeLeftBehind();
    assert.deepEqual([sent.length, notices.length, state()], [1, 0, 'idle']);
  });

  it('is sent when only its screen was ended, once, whatever the first picker answers later', async () => {
    const lost = pickerOf();
    const choosing = picking.choose(lost.open);
    leftBehind = picked(photo(1));
    picking.cameToFront();
    await settle();
    assert.deepEqual([sent, state()], [[[photo(1)]], 'idle']);
    lost.resolve(picked(photo(1)));
    await choosing;
    assert.equal(sent.length, 1);
  });

  it('is said when it could not be copied', async () => {
    picking['deps'].leftBehind = async () => {
      throw new Error('ENOSPC');
    };
    await picking.takeLeftBehind();
    assert.deepEqual(notices.map((n) => n.title), ['Nothing was sent']);
  });
});

describe('the copies the photo picker made', () => {
  it('are deleted, and nothing else is', () => {
    const folder = path.join(Paths.cache.path, 'ImagePicker');
    fs.mkdirSync(folder, { recursive: true });
    const [copy, other] = [path.join(folder, 'one.jpg'), path.join(Paths.cache.path, 'log.txt')];
    fs.writeFileSync(copy, 'copy');
    fs.writeFileSync(other, 'mine');
    const uriOf = (file: string) => ({ uri: `file://${file.replaceAll('\\', '/')}` });
    const [gone, wayOut] = [path.join(folder, 'gone.jpg'), `${folder}/../log.txt`];
    dropCopies([uriOf(copy), uriOf(other), uriOf(gone), uriOf(wayOut), { uri: 'content://media/ImagePicker/1' }]);
    assert.deepEqual([fs.existsSync(copy), fs.existsSync(other)], [false, true]);
  });
});

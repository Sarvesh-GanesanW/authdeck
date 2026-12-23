/** Putting files in place while others have them open, as Windows makes hard. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { placeNew, renameOver, renameOverAsync } from '../src/files';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck files Łódź 工 '));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
let made = 0;
const file = (text: string) => {
  const name = path.join(dir, `f${made++}`);
  fs.writeFileSync(name, text);
  return name;
};

describe('renameOver', () => {
  for (const [name, rename] of [['at once', renameOver], ['without holding up the event loop', renameOverAsync]] as const) {
    it(`replaces a file someone has open the whole time, ${name}`, async () => {
      const [target, temp] = [file('old'), file('new')];
      const reader = fs.openSync(target, 'r');
      try {
        await rename(temp, target);
        assert.equal(fs.readFileSync(target, 'utf8'), 'new');
        assert.equal(fs.readFileSync(reader, 'utf8'), 'old', 'the reader keeps the file it opened');
      } finally {
        fs.closeSync(reader);
      }
      assert.deepEqual(fs.readdirSync(dir).filter((entry) => entry.endsWith('.old')), []);
    });

    it(`leaves a folder in the target's place alone, ${name}`, async () => {
      const temp = file('new');
      const folder = `${temp}-folder`;
      fs.mkdirSync(folder);
      await assert.rejects(async () => rename(temp, folder));
      assert.ok(fs.statSync(folder).isDirectory());
      assert.equal(fs.readFileSync(temp, 'utf8'), 'new');
    });
  }
});

describe('placeNew', () => {
  it('places a file only where nothing is, also on a disk without hard links', (t) => {
    const temp = file('new');
    const link = () => t.mock.method(fs, 'linkSync', () => {
      throw Object.assign(new Error('no links here'), { code: 'EISDIR' });
    });
    for (const without of [false, true]) {
      if (without) link();
      const target = `${temp}-${without}`;
      placeNew(temp, target);
      assert.equal(fs.readFileSync(target, 'utf8'), 'new');
      const taken = file('taken');
      assert.throws(() => placeNew(temp, taken), { code: 'EEXIST' });
      assert.equal(fs.readFileSync(taken, 'utf8'), 'taken');
    }
  });
});

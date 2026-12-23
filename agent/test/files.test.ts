/** Putting files in place while others have them open, as Windows makes hard. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { loadConfig, updateConfig } from '../src/config';
import { placeNew, putBackAllMovedAside, renameOver, renameOverAsync } from '../src/files';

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

describe('a program that ended between the two renames', { skip: process.platform !== 'win32' && 'only Windows needs two' }, () => {
  const ASIDE = '.0f8fad5b-d9cb-469f-a165-70867728950e.old';

  it('costs no pairing: the next one to read agent.json gets the old file back', () => {
    const home = fs.mkdtempSync(path.join(dir, 'home-'));
    const before = updateConfig(home, (config) => void config.devices.push({ deviceId: 'pad', deviceName: 'Pad', pairedAt: '', lastSeenAt: '' }));
    fs.renameSync(path.join(home, 'agent.json'), path.join(home, `agent.json${ASIDE}`));
    assert.deepEqual(loadConfig(home), before);
    assert.deepEqual(fs.readdirSync(home), ['agent.json']);
  });

  it('costs nothing in the folders below either, once the agent starts', () => {
    const home = fs.mkdtempSync(path.join(dir, 'home-'));
    fs.mkdirSync(path.join(home, 'env'));
    fs.writeFileSync(path.join(home, 'env', `projects.json${ASIDE}`), 'mine');
    fs.writeFileSync(path.join(home, 'other.json'), 'new');
    fs.writeFileSync(path.join(home, `other.json${ASIDE}`), 'old');
    fs.writeFileSync(path.join(home, 'notes.old'), 'not ours');
    putBackAllMovedAside(home);
    assert.deepEqual(fs.readdirSync(home, { recursive: true }).sort(), ['env', path.join('env', 'projects.json'), 'notes.old', 'other.json']);
    assert.equal(fs.readFileSync(path.join(home, 'env', 'projects.json'), 'utf8'), 'mine');
    assert.equal(fs.readFileSync(path.join(home, 'other.json'), 'utf8'), 'new');
  });
});

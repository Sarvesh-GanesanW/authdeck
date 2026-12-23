import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { candidateName, InvalidNameError, placeWithoutOverwrite, sanitizeName } from '../names.ts';

test('a name with path parts becomes one plain name', () => {
  assert.equal(sanitizeName('../../etc/passwd'), '_.._etc_passwd');
  assert.equal(sanitizeName('..\\..\\boot.ini'), '_.._boot.ini');
  assert.equal(sanitizeName('/abs/path.txt'), '_abs_path.txt');
});

test('dot names, control characters and Windows device names are made harmless', () => {
  assert.throws(() => sanitizeName('..'), InvalidNameError);
  assert.throws(() => sanitizeName(' . '), InvalidNameError);
  assert.equal(sanitizeName('.hidden'), 'hidden');
  assert.equal(sanitizeName('a\u0000b\nc.txt'), 'a_b_c.txt');
  assert.equal(sanitizeName('CON.txt'), '_CON.txt');
  assert.equal(sanitizeName('trailing. '), 'trailing');
});

test('long names are cut on a character boundary under 240 bytes', () => {
  const name = sanitizeName('é'.repeat(300) + '.txt');
  assert.ok(Buffer.byteLength(name) <= 240);
  assert.ok(!name.includes('�'));
});

test('collision names count up before the extension', () => {
  assert.equal(candidateName('photo.jpg', 0), 'photo.jpg');
  assert.equal(candidateName('photo.jpg', 1), 'photo (1).jpg');
  assert.equal(candidateName('archive.tar.gz', 2), 'archive.tar (2).gz');
  assert.equal(candidateName('README', 1), 'README (1)');
});

test('placing a file never replaces one that exists', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-names-'));
  try {
    fs.writeFileSync(path.join(folder, 'a.txt'), 'old');
    const part = path.join(folder, 'x.part');
    fs.writeFileSync(part, 'new');
    assert.equal(placeWithoutOverwrite(part, folder, 'a.txt'), 'a (1).txt');
    assert.equal(fs.readFileSync(path.join(folder, 'a.txt'), 'utf8'), 'old');
    assert.equal(fs.readFileSync(path.join(folder, 'a (1).txt'), 'utf8'), 'new');
    assert.equal(fs.existsSync(part), false);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

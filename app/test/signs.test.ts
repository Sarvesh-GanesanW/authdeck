/// <reference types="node" />
/**
 * Every icon name an older version could save on a key leads to a sign with the same meaning, so no
 * deck loses a picture. test/oldSignNames.json is the full list of what those versions offered.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { signOfOldName } from '../src/ui/oldSigns';
import { isGlyphName, resolveGlyph } from '../src/ui/resolveGlyph';
import { GLYPH_NAMES, SIGNS } from '../src/ui/signs';

const old = JSON.parse(readFileSync(join(__dirname, 'oldSignNames.json'), 'utf8')) as { pixel: string[]; first: string[] };

describe('signs saved by older versions', () => {
  it('knows every name of the pixel set', () => {
    assert.equal(old.pixel.length, 705);
    // "box" is a real name; for anything else it would mean the name was not understood.
    const lost = old.pixel.filter((name) => name !== 'box' && resolveGlyph(name) === 'box');
    assert.deepEqual(lost, []);
  });

  it('knows every name of the first set', () => {
    assert.ok(old.first.length >= 50);
    const lost = old.first.filter((name) => name !== 'Box' && resolveGlyph(name) === 'box');
    assert.deepEqual(lost, []);
  });

  it('leads only to signs that exist', () => {
    for (const name of [...old.pixel, ...old.first]) assert.ok(isGlyphName(resolveGlyph(name)), name);
  });

  it('keeps the meaning of the ones on starter decks', () => {
    const expected: Record<string, string> = {
      home: 'house',
      close: 'x',
      robot: 'bot',
      'settings-cog': 'settings',
      tools: 'hammer',
      docker: 'container',
      'robot-face-sad': 'bot-off',
      'key-solid': 'key',
      'usb-glyph': 'usb',
      FileCode: 'file-code',
      GitBranch: 'git-branch',
      Trash2: 'trash',
      House: 'house',
    };
    for (const [name, sign] of Object.entries(expected)) assert.equal(resolveGlyph(name), sign, name);
  });

  it('shows a plain box for a name nobody saved, even one every object has', () => {
    for (const name of ['', 'nonsense', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      assert.equal(signOfOldName(name), undefined, name);
      assert.equal(resolveGlyph(name), 'box', name);
    }
  });
});

describe('the signs themselves', () => {
  it('are outlines that start at a fixed point, so one path can hold several shapes', () => {
    for (const name of GLYPH_NAMES) assert.match(SIGNS[name], /^M\s*[-\d.]/, name);
  });
});

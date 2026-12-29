/// <reference types="node" />
/**
 * Rules of the look that can be read from the code: colours are named in one file, a device that
 * is a phone is drawn as one, and what is chosen is also said to the browser.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, it } from 'node:test';

const src = join(__dirname, '..', 'src');
const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((name) => /\.tsx?$/.test(name))
  .map((name) => ({ name: relative(src, join(src, name)).split(sep).join('/'), text: readFileSync(join(src, name), 'utf8') }));

const linesWith = (what: RegExp, except: string[] = []) =>
  files
    .filter((file) => !except.includes(file.name))
    .flatMap((file) => file.text.split('\n').flatMap((line, i) => (what.test(line) ? [`${file.name}:${i + 1} ${line.trim()}`] : [])));

describe('the look, in the code', () => {
  it('finds the files', () => assert.ok(files.length > 100));

  it('names every colour in theme/colorways.ts and nowhere else', () => {
    assert.deepEqual(linesWith(/['"`]#[0-9a-f]{3,8}['"`]|\brgba?\(|\bhsla?\(|olor(=|: ?)["'](white|black|red|gr[ae]y)["']/i, ['theme/colorways.ts']), []);
  });

  it('draws a phone as a phone, not as a telephone receiver', () => {
    assert.deepEqual(linesWith(/icon="phone"|'tablet' : 'phone'/), []);
  });

  it('brings the keyboard of an iPhone in the colours of the app', () => {
    const fields = files.flatMap((file) => file.text.match(/<TextInput\s[^]*?\/>/g) ?? []);
    assert.ok(fields.length >= 5);
    for (const field of fields) assert.match(field, /keyboardAppearance=\{cw\.dark \? 'dark' : 'light'\}/);
  });

  it('goes to the next field with the key that says so, and keeps the keyboard meanwhile', () => {
    const fields = files.flatMap((file) => file.text.match(/<(?:TextInput|WordField)\s[^]*?\/>/g) ?? []).filter((field) => /returnKeyType=[^\n]*'next'/.test(field));
    assert.ok(fields.length >= 2);
    for (const field of fields) {
      assert.match(field, /onSubmitEditing=/);
      assert.match(field, /submitBehavior=\{[^\n]*'submit'/);
    }
  });

  it('suggests no sparkles', () => {
    const picker = files.find((file) => file.name === 'screens/edit/GlyphPicker.tsx');
    assert.ok(picker);
    assert.doesNotMatch(picker.text, /sparkle/);
  });

  it('says which tab is the current one in the words the browser reads', () => {
    for (const file of files) {
      const tabs = file.text.match(/<Pressable[^]*?accessibilityRole="tab"[^]*?style=/g) ?? [];
      for (const tab of tabs) assert.match(tab, /aria-selected=/, file.name);
    }
    assert.ok(files.some((file) => /accessibilityRole="tab"/.test(file.text)));
  });
});

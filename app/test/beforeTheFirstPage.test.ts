// Two checks of what the app saved run before its first page, so each has a short way that leaves out what takes a
// slow phone long to read. Both have to come to what the long way comes to.
import './native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseLinkPublicKey } from '../src/link/keys';
import { isLinkKey } from '../src/net/storedData';
import { drawsNothing, withoutInvisible } from '../src/net/unicodeNames';
import { toBase64Url } from '../src/vault/bytes';
import { newLinkKey } from './linkServers';

const longWay = (value: string): boolean => {
  try {
    parseLinkPublicKey(value);
    return true;
  } catch {
    return false;
  }
};

describe('what is checked before the first page', () => {
  it('a saved key passes exactly when the link would take it', () => {
    const key = toBase64Url(newLinkKey().public);
    const saved = ['', key, key.slice(0, -1), `${key}A`, `${key}=`, ` ${key}`, key.replace(/.$/, '!'), key.replace(/^./, '+'), key.replace(/^./, '/'), 'not a key'];
    for (let bytes = 0; bytes <= 64; bytes++) saved.push(toBase64Url(new Uint8Array(bytes).fill(bytes)));
    // The last sign of a key holds two bits too many, and only one of each four spellings is right.
    for (const last of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_') saved.push(key.slice(0, -1) + last);
    for (const text of saved) assert.equal(isLinkKey(text), longWay(text), text);
    assert.equal(saved.filter(isLinkKey).length > 1, true);
    for (const other of [null, undefined, 7, {}, [key]]) assert.equal(isLinkKey(other), false);
  });

  it('a plain name is given back as it is, and every other one loses what draws nothing', () => {
    for (let cp = 0x20; cp <= 0x7e; cp++) assert.equal(drawsNothing(cp), false, `U+${cp.toString(16)}`);
    const plain = Array.from({ length: 0x5f }, (_, i) => String.fromCharCode(0x20 + i)).join('');
    assert.equal(withoutInvisible(plain), plain);
    for (let cp = 0; cp <= 0xffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const char = String.fromCharCode(cp);
      assert.equal(withoutInvisible(`Work${char}bench`), drawsNothing(cp) ? 'Workbench' : `Work${char}bench`, `U+${cp.toString(16)}`);
    }
    assert.equal(withoutInvisible('Workbench\n'), 'Workbench');
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseFoundAsn, parseVisibleProcessList, previousFrontApp } from '../src/focusReturn';

// Shapes as lsappinfo printed them on macOS (the computer deck spike).
const VISIBLE = 'ASN:0x0-0x53053-"Ghostty": ASN:0x0-0xebbebb-"TextEdit": ASN:0x0-0xaecaec-"Claude": ';

describe('focus return on macOS', () => {
  it('reads the front-to-back list and the own ASN', () => {
    assert.deepEqual(parseVisibleProcessList(VISIBLE), ['ASN:0x0-0x53053', 'ASN:0x0-0xebbebb', 'ASN:0x0-0xaecaec']);
    assert.equal(parseFoundAsn('ASN:0x0-0xebfebf-"Electron":\n'), 'ASN:0x0-0xebfebf');
    assert.equal(parseFoundAsn(''), null);
  });

  it('returns to the app in front before the deck, skipping the deck itself', () => {
    const list = ['ASN:0x0-0xebfebf', 'ASN:0x0-0xebbebb', 'ASN:0x0-0x53053'];
    assert.equal(previousFrontApp(list, 'ASN:0x0-0xebfebf'), 'ASN:0x0-0xebbebb');
    assert.equal(previousFrontApp(['ASN:0x0-0xebfebf'], 'ASN:0x0-0xebfebf'), null, 'nothing else is open');
  });
});

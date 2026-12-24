/** Codes no site and no agent makes: very long, binary, an address, a command. Any phone may be held in front of one. */
import './native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scanQr } from '../src/auth/engine/importer';
import { isOlderPairLink, parsePairLink } from '../src/net/discovery';
import { migrationUri } from './helpers';

/** What a QR code can hold at most: digits, capital letters, bytes. */
const DIGITS = '1234567890'.repeat(709).slice(0, 7089);
const long = (start: string) => start + 'A%'.repeat(2000).slice(0, 2953 - start.length);
const BYTES = String.fromCharCode(...Array.from({ length: 2953 }, (_, i) => (i * 31) % 256));
const ODD = [
  DIGITS,
  BYTES,
  '\u0000',
  '\ufffd'.repeat(900),
  'https://example.com/?x=1#y',
  'intent://pair#Intent;scheme=authdeck;package=dev.authdeck.app;end',
  'javascript:alert(1)',
  '"; rm -rf ~ & del /s *.* | $(reboot)',
  `authdeck://pair?${BYTES}`,
  `authdeck://pair?${'&'.repeat(2900)}`,
  long('authdeck://pair?v=2&n='),
  `authdeck://pair?v=2&n=x&h=${'1.1.1.1,'.repeat(350)}&p=1&k=x&s=x`,
  `otpauth://totp/${BYTES}`,
  `otpauth://${'Your vault is lost. '.repeat(140)}/x?secret=JBSWY3DPEHPK3PXP`,
  `otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&algorithm=${'M'.repeat(2800)}`,
  `otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=${'9'.repeat(2800)}`,
  `otpauth://totp/x?${'k'.repeat(2800)}=%`,
  `otpauth://totp/x?secret=${'A'.repeat(2800)}`,
  long('otpauth://totp/x?secret='),
  long('otpauth-migration://offline?data='),
  `otpauth-migration://offline?data=${'CiQ'.repeat(950)}`,
  `otpauth-migration:${BYTES}`,
];

describe('odd codes', () => {
  it('are no pairing code, and nothing throws', () => {
    for (const text of ODD) {
      assert.equal(parsePairLink(text), null, text.slice(0, 60));
      assert.equal(isOlderPairLink(text), false, text.slice(0, 60));
    }
  });

  it('add no account, and what is wrong is said in a line or two', () => {
    for (const text of ODD) {
      const start = performance.now();
      const { preview } = scanQr(text, []);
      assert.ok(performance.now() - start < 500, `slow: ${text.slice(0, 60)}`);
      assert.deepEqual(preview.accounts, [], text.slice(0, 60));
      assert.equal(preview.problems.length, 1);
      assert.ok(preview.problems[0]!.length <= 240, `${preview.problems[0]!.length} letters: ${preview.problems[0]!.slice(0, 60)}`);
    }
  });

  it('in an export: a name that never ends is cut in the sentence about it', () => {
    const { preview } = scanQr(migrationUri([{ secret: 'long-secret-0001', name: 'x'.repeat(2000), issuer: '', algorithm: 1 }], { id: 1, index: 0, size: 1 }), []);
    assert.deepEqual(preview.accounts, []);
    assert.match(preview.problems[0]!, /^x{64}…: /);
    assert.ok(preview.problems[0]!.length < 300);
  });
});

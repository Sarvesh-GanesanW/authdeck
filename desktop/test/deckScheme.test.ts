import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { computerNameArgument, computerNameFromArgv } from '../src/main/deck/computerNameArgument.ts';
import { deckAssetFile, deckContentSecurityPolicy, isDeckDownload } from '../src/main/deck/scheme.ts';

const ROOT = path.resolve('/deck-export');

describe('deck page files', () => {
  it('serves only files inside the export folder', () => {
    assert.equal(deckAssetFile(ROOT, 'authdeck-deck://app/'), path.join(ROOT, 'index.html'));
    assert.equal(deckAssetFile(ROOT, 'authdeck-deck://app/index.html'), path.join(ROOT, 'index.html'));
    assert.equal(deckAssetFile(ROOT, 'authdeck-deck://app/_expo/static/js/web/index-1.js?x=1'), path.join(ROOT, '_expo/static/js/web/index-1.js'));
    assert.equal(deckAssetFile(ROOT, 'authdeck-deck://app/assets/a%20b.wav'), path.join(ROOT, 'assets/a b.wav'));
    assert.equal(deckAssetFile(ROOT, 'authdeck-deck://app/%2e%2e/secret'), path.join(ROOT, 'secret'), 'the URL parser removes dot segments first');
    for (const url of [
      'authdeck-deck://other/index.html',
      'https://app/index.html',
      'authdeck-deck://app/..%2f..%2fetc/passwd',
      'authdeck-deck://app/a%5c..%5c..%5cx',
      'authdeck-deck://app/%00',
      'authdeck-deck://app/%E0%A4%A',
      'not a url',
    ]) assert.equal(deckAssetFile(ROOT, url), null, url);
  });

  it('allows scripts and connections only to its own files and the agent on loopback', () => {
    const csp = deckContentSecurityPolicy(47614);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /connect-src 'self' ws:\/\/127\.0\.0\.1:47614 http:\/\/127\.0\.0\.1:47614(;|$)/);
    assert.doesNotMatch(csp, /unsafe-eval/);
    assert.equal(csp.match(/unsafe-inline/g)?.length, 1, 'inline styles only');
    for (const directive of ["base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", "object-src 'none'"]) assert.ok(csp.includes(directive), directive);
  });

  it('lets the deck save only what it made itself', () => {
    assert.equal(isDeckDownload('blob:authdeck-deck://app/7f0c-11'), true);
    assert.equal(isDeckDownload('data:application/json;base64,e30='), true);
    for (const url of ['https://example.com/x.json', 'blob:https://example.com/1', 'file:///etc/passwd']) assert.equal(isDeckDownload(url), false, url);
  });

  it('hands the computer name to the preload as one argument', () => {
    const argument = computerNameArgument('Sam\'s Mac = mini & co');
    assert.equal(computerNameFromArgv(['electron', '--type=renderer', argument], 'x'), 'Sam\'s Mac = mini & co');
    assert.equal(computerNameFromArgv(['electron'], 'This computer'), 'This computer');
    assert.equal(computerNameFromArgv(['--authdeck-deck-computer=%E0%A4%A'], 'This computer'), 'This computer');
  });
});

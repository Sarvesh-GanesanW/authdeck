import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { notificationOptions, notificationText } from '../src/main/notificationText.ts';

describe('notification text', () => {
  it('escapes markup characters on Linux, where libnotify reads markup', () => {
    assert.equal(notificationText('<b>Q&A</b> report.pdf', 'linux'), '&lt;b&gt;Q&amp;A&lt;/b&gt; report.pdf');
  });

  it('escapes an ampersand that already looks like an entity, so it shows as typed', () => {
    assert.equal(notificationText('R&amp;D.txt', 'linux'), 'R&amp;amp;D.txt');
  });

  it('leaves text as given on macOS and Windows', () => {
    for (const platform of ['darwin', 'win32'] as const) assert.equal(notificationText('<i>a & b</i>', platform), '<i>a & b</i>');
  });

  it('escapes both title and body', () => {
    assert.deepEqual(notificationOptions({ title: 'Got <a href="x">', body: 'from Ada & Co' }, 'linux'), { title: 'Got &lt;a href="x"&gt;', body: 'from Ada &amp; Co' });
  });
});

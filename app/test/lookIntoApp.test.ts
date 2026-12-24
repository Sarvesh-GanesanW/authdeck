import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { deflateRawSync } from 'node:zlib';

import { googleClasses, lookInto } from '../scripts/look-into-app.mjs';

/** A small zip, as an .apk or .ipa is one; every second file is packed, the others lie in it as they are. */
function zip(files: Record<string, Buffer | string>): Buffer {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  Object.entries(files).forEach(([name, contents], i) => {
    const raw = Buffer.from(contents as string);
    const data = i % 2 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(4, 28); // four bytes of filling, as in an .apk
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(i % 2 ? 8 : 0, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), Buffer.alloc(4), data);
    list.push(entry, Buffer.from(name));
    at += 34 + name.length + data.length;
  });
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(list.length / 2, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...list, end]);
}

const HOME = '/Users/ada';
const problems = (files: Record<string, Buffer | string>): string[] => lookInto(zip(files), HOME).problems;

describe('the look into a finished app', () => {
  test('finds nothing in a clean one, and only names the paths of others', () => {
    const seen = lookInto(
      zip({ 'classes.dex': 'Lokhttp3/OkHttp; com.google.android.gms.org.conscrypt. com.google.zxing.Reader', 'lib/a.so': '/Users/runner/work/x.cpp /Users/Shared/app/y.cpp' }),
      HOME,
    );
    assert.deepEqual(seen, { files: 2, problems: [], others: ['/Users/runner'] });
  });

  test('finds a part of Google in the code, in a file name and in a table with two bytes for each letter', () => {
    assert.deepEqual(problems({ 'a.txt': '', 'classes.dex': 'xLcom/google/mlkit/vision/Barcode;' }), ['com/google/mlkit/vision/Barcode in classes.dex']);
    assert.deepEqual(problems({ 'lib/libbarhopper_v3.so': '' }), ['libbarhopper_v3 in lib/libbarhopper_v3.so']);
    const manifest = Buffer.from('com.google.android.gms.version', 'utf16le');
    assert.deepEqual(problems({ 'a.txt': '', 'AndroidManifest.xml': manifest }), ['com.google.android.gms.version in AndroidManifest.xml']);
    assert.deepEqual(problems({ 'Payload/AuthDeck.app/AuthDeck': 'MLKitBarcodeScanning' }), ['MLKitBarcodeScanning in Payload/AuthDeck.app/AuthDeck']);
  });

  test('finds the home folder of whoever built it', () => {
    assert.deepEqual(problems({ 'a.txt': '', 'lib/a.so': '/Users/ada/.gradle/caches/x.h' }), ['the home folder of this computer in lib/a.so']);
  });

  test("reads the real names of classes from R8's mapping", () => {
    const mapping = 'com.google.zxing.Reader -> a.b:\n    void com.google.android.gms.Old.x() -> a\ncom.google.android.gms.common.Feature -> a.c:\n';
    assert.deepEqual(googleClasses(mapping), ['com.google.android.gms.common.Feature']);
  });
});

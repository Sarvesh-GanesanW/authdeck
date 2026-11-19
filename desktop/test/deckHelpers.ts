import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Sealer } from '../src/main/deck/sealedFile.ts';

/** A fresh folder under the system temp dir; never the person's AuthDeck folder. */
export function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-deck-test-'));
}

/** Stands in for safeStorage: reversible, and the file never holds the text as written. */
export const fakeSealer: Sealer = {
  seal: async (text) => Buffer.from(text, 'utf8').map((byte) => byte ^ 0x5a),
  open: async (sealed) => Buffer.from(sealed).map((byte) => byte ^ 0x5a).toString('utf8'),
};

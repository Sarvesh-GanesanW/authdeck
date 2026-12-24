/**
 * File names that arrive from a device are data. They become one plain name inside the receive
 * folder, never a path, and an existing file is never replaced: the new one becomes "name (1).ext".
 */
import type { BigIntStats } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { renameOverAsync } from '../files';

/** Most file systems cap a name at 255 bytes; leave room for " (9999)". */
const MAX_NAME_BYTES = 240;
const MAX_COLLISION_SUFFIX = 9999;
// Windows refuses these as names whatever the extension (CONIN$ and CONOUT$ open the console). Windows also drops trailing spaces and
// dots from the stem, so "CON .txt" is CON too: the stem is tested after trimming them.
const WINDOWS_RESERVED_STEM = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;
// Control characters (C0, DEL and C1), line and paragraph separators, path separators and the
// characters Windows forbids.
const FORBIDDEN_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}<>:"/\\|?*]/gu;
// Format characters (bidi overrides, zero-width joiners) can make "exe.txt" read as "txt.exe".
const FORMAT_CHARACTERS = /\p{Cf}/gu;

export class InvalidNameError extends Error {}

function truncateUtf8(text: string, maxBytes: number): string {
  let out = '';
  for (const character of text) {
    if (Buffer.byteLength(out + character, 'utf8') > maxBytes) break;
    out += character;
  }
  return out;
}

function isWindowsReserved(name: string): boolean {
  const stem = name.split('.')[0]!.replace(/[.\s]+$/, '');
  return WINDOWS_RESERVED_STEM.test(stem);
}

/** Turns a device-supplied name into one safe file name. Throws only when nothing usable is left. */
export function sanitizeName(raw: string): string {
  const replaced = raw.normalize('NFC').replace(FORBIDDEN_CHARACTERS, '_').replace(FORMAT_CHARACTERS, '_');
  // Leading dots would hide the file or make "." and ".."; trailing dots and spaces break Windows.
  const trimmed = replaced.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (trimmed.length === 0) throw new InvalidNameError('The file name is empty after removing characters that are not allowed.');
  const safe = isWindowsReserved(trimmed) ? `_${trimmed}` : trimmed;
  // Cutting can leave a trailing dot or space again, exposing a reserved stem that had text after it.
  const cut = truncateUtf8(safe, MAX_NAME_BYTES).replace(/[.\s]+$/, '');
  if (cut.length === 0) throw new InvalidNameError('The file name is empty after removing characters that are not allowed.');
  if (!isWindowsReserved(cut)) return cut;
  return truncateUtf8(`_${cut}`, MAX_NAME_BYTES).replace(/[.\s]+$/, '');
}

export function candidateName(name: string, attempt: number): string {
  if (attempt === 0) return name;
  const extension = path.extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  return `${stem} (${attempt})${extension}`;
}

/** Anything at the path counts, a link that leads nowhere too. */
async function isTaken(file: string): Promise<boolean> {
  return fsp.lstat(file).then(
    () => true,
    (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return false;
      throw err;
    },
  );
}

/** The name under which `placeWithoutOverwrite` put this very file in `folder`; null if it isn't there any more. */
export async function placedName(folder: string, name: string, isIt: (file: BigIntStats) => boolean): Promise<string | null> {
  for (let attempt = 0; attempt <= MAX_COLLISION_SUFFIX; attempt++) {
    const candidate = candidateName(name, attempt);
    const found = await fsp.lstat(path.join(folder, candidate), { bigint: true }).catch(() => null);
    if (!found) return null;
    if (found.isFile() && isIt(found)) return candidate;
  }
  return null;
}

/**
 * Moves `partFile` to `folder/name`, or "name (n).ext" for the first n that is free. The name is
 * claimed by an exclusive create (fails if it exists, and never follows a planted link), then the
 * part is renamed over that placeholder: no overwrite, and it works on FAT, exFAT and Windows,
 * where hard links don't. Returns the name used.
 */
export async function placeWithoutOverwrite(partFile: string, folder: string, name: string): Promise<string> {
  for (let attempt = 0; attempt <= MAX_COLLISION_SUFFIX; attempt++) {
    const target = path.join(folder, candidateName(name, attempt));
    // Windows opens a new file through a link to a folder that isn't there, and so would make it
    // wherever the link points; everywhere else 'wx' alone sees the link.
    if (await isTaken(target)) continue;
    try {
      await (await fsp.open(target, 'wx', 0o600)).close();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    try {
      await renameOverAsync(partFile, target);
    } catch (err) {
      await fsp.rm(target, { force: true });
      throw err;
    }
    return path.basename(target);
  }
  throw new Error(`Every name from "${name}" to "${candidateName(name, MAX_COLLISION_SUFFIX)}" is taken in the receive folder.`);
}

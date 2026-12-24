/** What the phone says about its files: how big one is now, how much room downloads have, and which are copies to throw away. */
import { File as FsFile, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

/** Kept free on the phone beyond every open download: DOWNLOAD_SPACE_RESERVE_BYTES in the native module. */
const RESERVE_BYTES = 256 * 1024 * 1024;

/**
 * The size of the file at [uri] now, or null when the phone doesn't say. An empty one counts as
 * unknown: the phone says 0 for what it can't read too. A file that belongs to another app is
 * measured only when its known size [isWrong]: some have to be read to the end for it.
 */
export function sizeNow(uri: string, isWrong: boolean): number | null {
  if (!uri.startsWith('file:') && !isWrong) return null;
  try {
    const { size } = new FsFile(uri);
    return typeof size === 'number' && size > 0 ? size : null;
  } catch {
    return null;
  }
}

/** Where the photo library's picker puts its copies, in AuthDeck's own cache. */
const PICKER_FOLDER = 'ImagePicker';

/** Deletes the copies among [files] that the photo library's picker made; no other file is touched. */
export function dropCopies(files: readonly { uri: string }[]): void {
  for (const { uri } of files) {
    const isCopy = uri.startsWith('file:') && uri.split('/').at(-2) === PICKER_FOLDER;
    if (!isCopy) continue;
    try {
      new FsFile(uri).delete();
    } catch {
      // The system clears the cache when it needs the room.
    }
  }
}

/**
 * Bytes downloads may still take, or null when only the native module can tell. An iPhone clears away
 * what it can do without when a download needs the room, which the free space here does not show.
 */
export function roomForDownloads(): number | null {
  if (Platform.OS !== 'android') return null;
  try {
    const free = Paths.availableDiskSpace;
    return typeof free === 'number' && free >= 0 ? Math.max(0, free - RESERVE_BYTES) : null;
  } catch {
    return null;
  }
}

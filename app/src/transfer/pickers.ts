/**
 * Picking files to send: photos and videos from the photo library, or any file through the system's
 * document picker. A document is read where it lies. Of photos and videos the library's picker makes
 * a copy in AuthDeck's cache first, and answers when the last one is there (see picking.ts).
 */
import * as DocumentPicker from 'expo-document-picker';
import { File as FsFile } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';

import type { OutgoingFile } from './controller';

/** What the person picked: the files AuthDeck can send, and the names of those it can't read. */
export interface PickedFiles {
  files: OutgoingFile[];
  unreadable: string[];
}

const NOTHING: PickedFiles = { files: [], unreadable: [] };

interface Picked {
  uri: string;
  name: string | null | undefined;
  size: number | null | undefined;
}

/** The last part of a URI's path, for pickers that don't give a name. */
export function nameFromUri(uri: string): string {
  const raw = uri.split('?')[0]!.split('/').pop() ?? '';
  if (!raw) return 'file';
  try {
    return decodeURIComponent(raw) || 'file';
  } catch {
    return raw || 'file';
  }
}

function sizeOf(item: Picked): number | null {
  if (typeof item.size === 'number' && Number.isSafeInteger(item.size) && item.size >= 0) return item.size;
  try {
    const size = new FsFile(item.uri).size;
    return typeof size === 'number' && size >= 0 ? size : null;
  } catch {
    return null;
  }
}

function toOutgoing(items: Picked[]): PickedFiles {
  const picked: PickedFiles = { files: [], unreadable: [] };
  for (const item of items) {
    const name = item.name || nameFromUri(item.uri);
    const size = sizeOf(item);
    if (size === null) picked.unreadable.push(name);
    else picked.files.push({ uri: item.uri, name, size });
  }
  return picked;
}

function fromLibrary(result: ImagePicker.ImagePickerResult): PickedFiles {
  if (result.canceled) return NOTHING;
  return toOutgoing(result.assets.map((asset) => ({ uri: asset.uri, name: asset.fileName, size: asset.fileSize })));
}

export async function pickPhotosAndVideos(): Promise<PickedFiles> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'],
    allowsMultipleSelection: true,
    selectionLimit: 0,
    quality: 1,
    // The file as it is in the library (HEIC stays HEIC), and videos without a re-encode.
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
    videoExportPreset: ImagePicker.VideoExportPreset.Passthrough,
  });
  return fromLibrary(result);
}

/** What was chosen in the photo library while Android ended AuthDeck, or its screen, behind the picker; null when nothing was. */
export async function photosLeftBehind(): Promise<PickedFiles | null> {
  const result = await ImagePicker.getPendingResultAsync();
  if (!result) return null;
  if ('code' in result) throw new Error(result.message);
  return fromLibrary(result);
}

export async function pickFiles(): Promise<PickedFiles> {
  const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: false, type: '*/*' });
  if (result.canceled) return NOTHING;
  return toOutgoing(result.assets.map((asset) => ({ uri: asset.uri, name: asset.name, size: asset.size })));
}

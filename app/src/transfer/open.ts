/**
 * Opens a received file. Android: the MediaStore item (or a FileProvider content URI on Android
 * 7–9, where downloads land as `file://` URIs) in an app that views it, with a read grant for that
 * app; falls back to the system share sheet if a `file://` URI cannot be wrapped into a content
 * URI, avoiding FileUriExposedException. iOS: the share sheet, which also offers Open in and Save
 * to Files.
 */
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

/** Intent.FLAG_GRANT_READ_URI_PERMISSION */
const GRANT_READ = 1;

/** Enough to pick a viewer for the common kinds; anything else lets Android ask. */
const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  heic: 'image/heic',
  webp: 'image/webp',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  pdf: 'application/pdf',
  txt: 'text/plain',
  zip: 'application/zip',
  apk: 'application/vnd.android.package-archive',
};

export function mimeTypeFor(name: string): string {
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return MIME_BY_EXTENSION[extension] ?? '*/*';
}

export interface OpenFileDeps {
  platform: string;
  toContentUri(fileUri: string): Promise<string>;
  launchView(data: string, type: string, flags: number): Promise<unknown>;
  share(uri: string, options: { mimeType?: string; dialogTitle: string }): Promise<void>;
}

const defaultDeps = (): OpenFileDeps => ({
  platform: Platform.OS,
  toContentUri: (fileUri) => FileSystem.getContentUriAsync(fileUri),
  launchView: (data, type, flags) => IntentLauncher.startActivityAsync('android.intent.action.VIEW', { data, type, flags }),
  share: (uri, options) => Sharing.shareAsync(uri, options),
});

export async function openReceivedFile(uri: string, name: string, deps: OpenFileDeps = defaultDeps()): Promise<void> {
  if (deps.platform === 'android') {
    const type = mimeTypeFor(name);
    if (/^file:/i.test(uri)) {
      let contentUri: string | null = null;
      try {
        const converted = await deps.toContentUri(uri);
        if (converted.startsWith('content://')) contentUri = converted;
      } catch {
        contentUri = null;
      }
      if (!contentUri) {
        await deps.share(uri, { mimeType: type, dialogTitle: name });
        return;
      }
      await deps.launchView(contentUri, type, GRANT_READ);
      return;
    }
    await deps.launchView(uri, type, GRANT_READ);
    return;
  }
  await deps.share(uri, { dialogTitle: name });
}

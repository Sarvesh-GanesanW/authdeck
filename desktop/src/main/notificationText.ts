/**
 * Text for a desktop notification. On Linux, libnotify servers read the title and body as markup,
 * so a file or device name with `<b>` or `&` in it would be drawn as markup; there `&`, `<` and `>`
 * are escaped. macOS and Windows show text as given.
 */
const MARKUP_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

export function notificationText(text: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'linux') return text;
  return text.replace(/[&<>]/g, (char) => MARKUP_ESCAPES[char]!);
}

/**
 * Title and body ready for Electron's Notification on `platform`. macOS and Windows put the app's icon on
 * it by themselves; a Linux desktop may not know the app (an AppImage), so there it goes along.
 */
export function notificationOptions(notice: { title: string; body: string }, platform: NodeJS.Platform = process.platform, icon?: string): { title: string; body: string; icon?: string } {
  return { title: notificationText(notice.title, platform), body: notificationText(notice.body, platform), ...(platform === 'linux' && icon ? { icon } : {}) };
}

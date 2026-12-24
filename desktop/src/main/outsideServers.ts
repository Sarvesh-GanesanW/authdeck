/**
 * Keeps the Chromium inside Electron from talking to anyone outside this computer.
 *
 * For every browser session Electron fetches a spelling dictionary from a server of Google on Windows and
 * Linux, even when every window has the spelling check off (webPreferences.spellcheck) and even after
 * setSpellCheckerEnabled(false). With no language to check it fetches nothing.
 *
 * The windows need this computer only: their own files, and the agent at 127.0.0.1. So Chromium also finds
 * no other host, whatever a later version would like to fetch. The agent itself runs in Node and is not
 * touched by this. No Electron import here, so it is tested as a plain function.
 */
import type { App } from 'electron';

export const NO_OTHER_HOST = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';

/** Call before the app is ready and before any session is made. */
export function reachNoOutsideServer(app: Pick<App, 'commandLine' | 'on'>): void {
  app.commandLine.appendSwitch('host-resolver-rules', NO_OTHER_HOST);
  app.on('session-created', (session) => session.setSpellCheckerLanguages([]));
}

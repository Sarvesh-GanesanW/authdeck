import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Protocol } from 'electron';
import { COMPUTER_DECK_HOST, COMPUTER_DECK_ORIGIN, COMPUTER_DECK_SCHEME } from '../../../../agent/src/protocol.ts';
import { DECK_AGENT_HOST } from './pairingTicket.ts';

export const DECK_INDEX_URL = `${COMPUTER_DECK_ORIGIN}/index.html`;

/** Standard and secure, so the page gets a real origin, storage and fetch; stream, for sound files. */
export const DECK_SCHEME_PRIVILEGES: Electron.CustomScheme = {
  scheme: COMPUTER_DECK_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
};

/**
 * The page may load only its own files and talk only to the agent on loopback. 'unsafe-inline'
 * is for styles alone: react-native-web writes style tags. No eval, no remote content.
 */
export function deckContentSecurityPolicy(agentPort: number): string {
  const agent = `${DECK_AGENT_HOST}:${agentPort}`;
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: data:",
    `connect-src 'self' ws://${agent} http://${agent}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; ');
}

/**
 * The file in the export folder a deck URL names, or null for anything else: another host, a
 * path that leaves the folder (dot segments or encoded separators), or a name with a NUL.
 */
export function deckAssetFile(root: string, requestUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${COMPUTER_DECK_SCHEME}:` || url.host !== COMPUTER_DECK_HOST) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  } catch {
    return null;
  }
  if (pathname.includes('\0') || pathname.includes('\\')) return null;
  const base = path.resolve(root);
  const file = path.resolve(base, `.${pathname}`);
  return file.startsWith(base + path.sep) ? file : null;
}

/** Downloads the deck itself makes (the deck backup, a blob or data URL); anything else is cancelled. */
export function isDeckDownload(url: string): boolean {
  return url.startsWith(`blob:${COMPUTER_DECK_ORIGIN}/`) || url.startsWith('data:');
}

function notFound(): Response {
  return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
}

/**
 * Serves the deck's web build from `root` only, on the deck session, with the CSP on every
 * response. `agentPort` is read per request, so a page loaded after a port change still connects.
 */
export function serveDeck(protocol: Protocol, root: string, agentPort: () => number, fetchFile: (url: string) => Promise<Response>): void {
  protocol.handle(COMPUTER_DECK_SCHEME, async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    const file = deckAssetFile(root, request.url);
    if (file === null || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return notFound();
    const response = await fetchFile(pathToFileURL(file).toString());
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', deckContentSecurityPolicy(agentPort()));
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Referrer-Policy', 'no-referrer');
    return new Response(response.body, { status: response.status, headers });
  });
}

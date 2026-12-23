/**
 * Websites that may show the deck, and through which door a connection comes in.
 *
 * A native app sends no Origin. A browser always sends the page's own, and a page can't change it,
 * so it says for certain which website is asking. The agent lets in: native apps, the computer deck
 * inside AuthDeck Agent, pages on this computer itself (the app's browser build), and the websites
 * on the list its person keeps in the agent's window. The list is empty at first. Every other page is refused, also `null` (a sandboxed
 * frame, a file) and plain http.
 */
import net from 'node:net';
import type { DeckEventName, DeckMethod, EnvEventName, EnvMethod, EventName, FileEventName, FileMethod, Method } from './protocol';
import { COMPUTER_DECK_ORIGIN, WEBSITE_METHODS } from './protocol';

/** The most websites on the list. */
export const MAX_WEBSITES = 20;
const MAX_ADDRESS_CHARS = 300;

export type Door =
  | { kind: 'app' }
  /** The computer deck, in its own window. No browser page can have this origin. It pairs like a phone. */
  | { kind: 'deck'; origin: string }
  /** A page on this computer: a full device as before 0.6, unless it asks for less when it pairs. */
  | { kind: 'local'; origin: string }
  /** A website on the list: it may press keys, and nothing else. */
  | { kind: 'website'; origin: string };

export const APP_DOOR: Door = { kind: 'app' };

/** A browser page on this computer itself. */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const host = url.hostname;
    return host === 'localhost' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  } catch {
    return false;
  }
}

/** Whether a connection comes from this computer. A browser on another one can't show this deck. */
export function isLoopbackAddress(address: string | undefined): boolean {
  return address === '::1' || /^(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(address ?? '');
}

const LOCAL_NAME = /^(?:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+local|localhost)\.?$/;

/**
 * Whether a request names this computer as the app does: by an address, "localhost" or a .local
 * name. Whoever owns another name can point it at this computer; a page under it then counts as the
 * same website as the agent, and its browser sends no Origin. No Host at all comes from no browser.
 */
export function namesThisComputer(host: string | undefined): boolean {
  if (host === undefined) return true;
  const name = host.toLowerCase().replace(/:\d{1,5}$/, '');
  const inBrackets = /^\[([^\]%]+)(?:%[\w.-]+)?\]$/.exec(name)?.[1];
  return inBrackets !== undefined ? net.isIPv6(inBrackets) : net.isIPv4(name) || LOCAL_NAME.test(name);
}

export class BadWebsite extends Error {}

/**
 * The exact address of a website from what a person typed or pasted: "https://groundwork.example".
 * A path after it is dropped, since a browser names a page by its site only. Throws BadWebsite with
 * a sentence for the person.
 */
export function websiteAddress(typed: string): string {
  const text = typed.trim();
  if (text === '') throw new BadWebsite('Type the address of the website.');
  if (text.length > MAX_ADDRESS_CHARS || /[\s\p{Cc}\p{Cf}*]/u.test(text)) throw new BadWebsite('That is not the address of a website.');
  if (!/^https:\/\//i.test(text)) throw new BadWebsite('The address has to begin with https://.');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new BadWebsite('That is not the address of a website.');
  }
  // "https://groundwork.example@evil.example" is evil.example.
  if (url.username !== '' || url.password !== '') throw new BadWebsite('The address may not hold a name or a password.');
  if (url.protocol !== 'https:' || url.hostname === '' || url.origin === 'null') throw new BadWebsite('That is not the address of a website.');
  if (isLoopbackOrigin(url.origin)) throw new BadWebsite('Pages on this computer do not need to be on the list.');
  return url.origin;
}

/** Whether an Origin header is, letter for letter, the address of a website that could be on the list. */
export function isWebsiteOrigin(origin: string): boolean {
  try {
    return websiteAddress(origin) === origin;
  } catch {
    return false;
  }
}

/** The door for a request with this Origin header, or null when it is refused. */
export function doorFor(origin: string | undefined, websites: readonly string[]): Door | null {
  if (origin === undefined) return APP_DOOR;
  if (origin === COMPUTER_DECK_ORIGIN) return { kind: 'deck', origin };
  if (websites.includes(origin) && isWebsiteOrigin(origin)) return { kind: 'website', origin };
  return isLoopbackOrigin(origin) ? { kind: 'local', origin } : null;
}

/** The browser's name from its User-Agent, for the list in the window: one of these words, never its own text. */
export function browserName(userAgent: string | undefined): string {
  const text = userAgent ?? '';
  if (/\bEdg(?:e|A|iOS)?\//.test(text)) return 'Edge';
  if (/\bFirefox\//.test(text)) return 'Firefox';
  if (/\bOPR\//.test(text)) return 'Opera';
  if (/\bChrome\//.test(text)) return 'Chrome';
  if (/\bSafari\//.test(text)) return 'Safari';
  return 'Browser';
}

/**
 * Every request the agent knows, and whether a website may make it. The type makes a new request
 * fail to compile until someone decides, and the answer for a website must match WEBSITE_METHODS.
 */
const WEBSITE_MAY: { readonly [M in Method | EnvMethod | DeckMethod | FileMethod]: M extends (typeof WEBSITE_METHODS)[number] ? true : false } = {
  ping: true,
  'deck.list': true,
  'deck.icons': true,
  'deck.press': true,
  'deck.offer': true,
  'work.folders': true,
  'work.start': true,
  'work.wrap': true,
  'deck.share': false,
  'apps.list': false,
  'apps.icons': false,
  'fs.list': false,
  'focus.get': false,
  run: false,
  'vault.list': false,
  'vault.read': false,
  'vault.append': false,
  'vault.beacons.read': false,
  'vault.beacons.write': false,
  'vault.forks.read': false,
  'vault.forks.write': false,
  'vault.retire': false,
  'vault.join.request': false,
  'vault.join.challenge': false,
  'vault.join.reveal': false,
  'vault.join.finish': false,
  'vault.join.cancel': false,
  'env.watch': false,
  'env.sets.list': false,
  'env.file.read': false,
  'env.file.write': false,
  'env.history.read': false,
  'env.request.answer': false,
  'env.grant.end': false,
  'env.join.request': false,
  'env.join.challenge': false,
  'env.join.reveal': false,
  'env.join.finish': false,
  'env.join.cancel': false,
  'file.offer': false,
  'file.pull': false,
  'file.token': false,
  'file.cancel': false,
};

/** Every request type there is, for the test that tries them all. */
export const ALL_METHODS = Object.keys(WEBSITE_MAY) as (keyof typeof WEBSITE_MAY)[];

/** The one gate for a website's requests. A name that isn't in the table is refused, whatever it is. */
export function websiteMayCall(method: string): boolean {
  return Object.hasOwn(WEBSITE_MAY, method) && WEBSITE_MAY[method as keyof typeof WEBSITE_MAY] === true;
}

const WEBSITE_HEARS: ReadonlySet<EventName | EnvEventName | DeckEventName | FileEventName> = new Set<DeckEventName>(['deck.changed', 'deck.state']);

/** The one gate for events: what app is in front, vault, env and file events never go to a website. */
export function websiteMayHear(event: EventName | EnvEventName | DeckEventName | FileEventName): boolean {
  return WEBSITE_HEARS.has(event);
}

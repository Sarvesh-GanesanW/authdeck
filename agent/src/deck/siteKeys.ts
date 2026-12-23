/**
 * Keys a website offers to the phone: "New item" of a Groundwork, for example. The phone sees them
 * in its list of apps, and a key that opens one calls that website from here. So the website never
 * needs a way to the phone, and the phone needs no account there.
 *
 * What a website gains by this is small on purpose. The agent calls only the address of the website
 * that offered the key, with the token that website gave for it, and opens only pages of that same
 * website. Nothing on this computer can be named in an offer.
 */
import crypto from 'node:crypto';
import type { AgentConfig } from '../config';
import { AgentError, PlainError } from '../errors';
import { readOwnFile, removeOwnFile, writeOwnFile } from '../ownFile';
import { allowedWebsites, printableName } from '../pairing';
import type { AppEntry, DeckMethods, SiteKey } from '../protocol';
import { RESULT_LIMITS } from '../resultLimits';

const SITE_KEYS_FILE = 'site-keys.json';
export const MAX_SITE_KEYS = 24;
const MAX_NAME = 40;
const MAX_LABEL = 80;
const MAX_ANSWER_BYTES = 20_000;
const CALL_TIMEOUT_MS = 10_000;
/** How long the pages a website may ask to open can be. */
const MAX_PATH = 500;
const KEY_ID = /^[A-Za-z0-9_-]{1,40}$/;
const TOKEN = /^[\x21-\x7e]{8,300}$/;
/** A path on the website itself: no second "/" at the start, which would name another website. */
const CALL_PATH = /^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/;
const ID_PREFIX = 'site:';

interface Offer {
  origin: string;
  name: string;
  path: string;
  token: string;
  keys: SiteKey[];
}

/** What a pressed key came to: a page to open in the browser, and a sentence for the phone. */
export interface SitePress {
  url?: string;
  note?: string;
}

export interface SiteKeysDeps {
  home: string;
  config: () => AgentConfig;
  /** The list on the phone changed. */
  changed: () => void;
  log: (line: string) => void;
  /** Tests answer themselves; the agent uses Node's fetch. */
  fetch?: typeof fetch;
}

export class SiteKeys {
  private offers = new Map<string, Offer>();
  private entries_: AppEntry[] = [];
  private placed = new Map<string, { offer: Offer; key: SiteKey }>();

  constructor(private readonly deps: SiteKeysDeps) {
    const stored = readOwnFile(deps.home, SITE_KEYS_FILE) as { offers?: unknown } | null;
    const kept = new Map<string, Offer>();
    for (const saved of Array.isArray(stored?.offers) ? (stored.offers as Offer[]) : []) {
      try {
        if (typeof saved.origin === 'string' && this.allowed(saved.origin)) kept.set(saved.origin, checkedOffer(saved.origin, saved as unknown as Record<string, unknown>, undefined));
      } catch {
        // Damaged: the website offers its keys again when it connects.
      }
    }
    this.place(kept);
  }

  /** The keys as the phone's list of apps shows them, by website and name. */
  entries(): AppEntry[] {
    return this.entries_;
  }

  has(id: string): boolean {
    return this.placed.has(id);
  }

  /** How many keys this website has on the phone, for the agent's window. */
  countOf(origin: string): number {
    return this.offers.get(origin)?.keys.length ?? 0;
  }

  /** `site` is the website the request came from, never something it says itself. */
  offer(site: string, params: Record<string, unknown>): DeckMethods['deck.offer']['result'] {
    const before = this.offers.get(site);
    if (params.keys === null) {
      if (before) this.save(new Map([...this.offers].filter(([origin]) => origin !== site)));
      return { kept: false };
    }
    // Without a token the website asks to change its keys and keep the token it gave before.
    if (params.token === undefined && !before) return { kept: false };
    const offer = checkedOffer(site, params, before?.token);
    if (JSON.stringify(offer) !== JSON.stringify(before)) this.save(new Map([...this.offers, [site, offer]]));
    return { kept: true };
  }

  /** agent.json changed: a website taken off the list takes its keys and its token with it. */
  settingsChanged(): void {
    const kept = new Map([...this.offers].filter(([origin]) => this.allowed(origin)));
    if (kept.size !== this.offers.size) this.save(kept);
  }

  async press(id: string): Promise<SitePress> {
    const placed = this.placed.get(id);
    if (!placed) throw new AgentError('not_found', 'The website does not offer this key anymore.', 'Switch its keys on again on the website, or pick another one.');
    const { offer, key } = placed;
    const host = new URL(offer.origin).host;
    let status: number;
    let answer: { said?: unknown; open?: unknown; error?: { message?: unknown } };
    try {
      const response = await (this.deps.fetch ?? fetch)(`${offer.origin}${offer.path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${offer.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ key: key.id }),
        // Never to another address with this token.
        redirect: 'error',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      status = response.status;
      answer = JSON.parse((await limitedText(response)) || '{}') as typeof answer;
      if (answer === null || typeof answer !== 'object') answer = {};
    } catch (err) {
      this.deps.log(`${offer.origin} did not answer to a key: ${(err as Error).message}`);
      throw new AgentError('failed', `${host} did not answer.`, 'Look whether the website opens in a browser on this computer.');
    }
    const said = sentence(answer.said);
    if (status === 401) throw new AgentError('refused', `${host} does not know this computer anymore.`, 'Open the website and switch its keys on again.');
    if (status < 200 || status > 299) throw new AgentError('failed', sentence(answer.error?.message) ?? `${host} could not do this.`);
    const url = answer.open === undefined ? undefined : pageOf(offer.origin, answer.open);
    return { ...(url ? { url } : {}), ...(said ? { note: said } : {}) };
  }

  /** Websites on the list, and pages of this computer that a browser is paired for. */
  private allowed(origin: string): boolean {
    const config = this.deps.config();
    return allowedWebsites(config).includes(origin) || (config.websiteDevices ?? []).some((d) => d.site === origin);
  }

  private save(offers: Map<string, Offer>): void {
    this.place(offers);
    try {
      if (offers.size === 0) removeOwnFile(this.deps.home, SITE_KEYS_FILE);
      else writeOwnFile(this.deps.home, SITE_KEYS_FILE, { version: 1, offers: [...offers.values()] });
    } catch (err) {
      this.deps.log(`could not save the keys of websites: ${(err as Error).message}`);
    }
    this.deps.changed();
  }

  private place(offers: Map<string, Offer>): void {
    this.offers = offers;
    this.placed = new Map();
    this.entries_ = [];
    for (const offer of offers.values()) {
      for (const key of offer.keys) {
        const id = `${ID_PREFIX}${crypto.createHash('sha256').update(`${offer.origin}\n${key.id}`).digest('base64url').slice(0, 24)}`;
        this.placed.set(id, { offer, key });
        // The website's own address always stands beside it, whatever it calls itself.
        this.entries_.push({ id, name: `${offer.name}: ${key.label}`.slice(0, RESULT_LIMITS.appName), detail: new URL(offer.origin).host, hasIcon: false });
      }
    }
  }
}

function checkedOffer(origin: string, params: Record<string, unknown>, tokenBefore: string | undefined): Offer {
  const bad = (): never => {
    throw new PlainError('bad_request', 'These keys cannot be put on a phone.');
  };
  const text = (value: unknown, max: number): string => {
    const clean = typeof value === 'string' && value.length <= 1000 ? printableName(value).slice(0, max) : '';
    return clean || bad();
  };
  const token = params.token ?? tokenBefore;
  if (typeof token !== 'string' || !TOKEN.test(token)) return bad();
  if (typeof params.path !== 'string' || params.path.length > MAX_PATH || !CALL_PATH.test(params.path)) return bad();
  if (!Array.isArray(params.keys) || params.keys.length > MAX_SITE_KEYS) return bad();
  const keys = params.keys.map((key: unknown) => {
    const { id, label } = (key ?? {}) as { id?: unknown; label?: unknown };
    if (typeof id !== 'string' || !KEY_ID.test(id)) return bad();
    return { id, label: text(label, MAX_LABEL) };
  });
  if (new Set(keys.map((k) => k.id)).size !== keys.length) return bad();
  return { origin, name: text(params.name, MAX_NAME), path: params.path, token, keys };
}

/** A page of that website, or undefined for anything else it may have answered. */
function pageOf(origin: string, open: unknown): string | undefined {
  if (typeof open !== 'string' || open.length > MAX_PATH || !/^\/(?!\/)/.test(open) || /[\s\p{Cc}\p{Cf}"'`^|<>\\%&]/u.test(open)) return undefined;
  const url = new URL(origin + open);
  return url.origin === origin ? url.href : undefined;
}

function sentence(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? printableName(value.slice(0, 1000)).slice(0, 300) || undefined : undefined;
}

async function limitedText(response: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += (part as Uint8Array).length;
    if (size > MAX_ANSWER_BYTES) throw new Error('The answer is too long.');
    parts.push(part as Uint8Array);
  }
  return Buffer.concat(parts).toString('utf8');
}

// From Groundwork, app/shared/yes.ts. Do not change it here: change it there and run node tools/to-authdeck.mjs in Groundwork.
// Say yes on the phone: a sign-in to Groundwork is confirmed on the phone with the number of two digits that the page shows.
// This one file is the agreement between the server and the phone, and the whole side of the phone. It imports nothing, so the app of Groundwork reads it from here and AuthDeck has a copy (node tools/to-authdeck.mjs). What belongs to the system of a phone is handed in: see `Tools`.
//
// How it goes: the page has checked the password. It asks the server, and the server asks the phone. The phone shows where the request comes from and wants the number, which the server never tells it. It signs the answer with a key that was made on the phone and stays there; the server only knows the other half. A request ends after two minutes, after one wrong number and after a no.

/** How long a request waits for an answer. */
export const YES_FOR = 120_000;
/** How long a code for a new phone works. */
export const ADD_FOR = 600_000;

/** Where a request comes from, seen from the account: the network the phone is in, one that was used before, one inside the company, the server itself, or none of these. */
export type Near = 'phone' | 'known' | 'inside' | 'server' | 'new';
/** What the phone learns about a sign-in. The number is not in it. `left` counts from the moment of the answer, so a clock that is wrong does no harm. `times` is how often the phone was asked in the last hour, this time included. */
export interface Asked { id: string; ip: string; device: string; near: Near; times: number; left: number }

/* ---- what is signed ---- */
const text = (what: string, ...of: (string | number | null)[]) => JSON.stringify(['groundwork yes 1', what, ...of]);
/** Said once, when a phone is added: the code from the page, and the key that belongs to the phone from then on. */
export const joinText = (code: string, key: string, name: string, app: string) => text('join', code, key, name, app);
export const openText = (phone: string, at: number) => text('open', phone, at);
export const byeText = (phone: string, at: number) => text('bye', phone, at);
/** What the person saw is signed too, so a yes to one place is never a yes to another. Without a number it is a no. */
export const answerText = (phone: string, a: Pick<Asked, 'id' | 'ip' | 'device'>, number: number | null) => text('answer', phone, a.id, a.ip, a.device, number);

/* ---- the code and the link for a new phone ---- */
/** Without the letters and numbers that people mix up. */
export const LETTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LONG = 12;
/** What someone typed, as the server knows it. Empty when it cannot be a code. */
export const tidyCode = (s: string) => { const t = s.toUpperCase().replace(/[\s-]+/g, ''); return t.length === CODE_LONG && [...t].every(x => LETTERS.includes(x)) ? t : ''; };
export const showCode = (s: string) => s.replace(/(.{4})(?=.)/g, '$1-');
const OWN = /^(localhost|127(\.\d{1,3}){3}|10(\.\d{1,3}){3}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|192\.168(\.\d{1,3}){2}|[a-z0-9-]+(\.[a-z0-9-]+)*\.(ts\.net|local))$/;
/** The address of a Groundwork, without a slash at the end. Over the internet it has to be encrypted, inside the own network it need not be. Empty when it cannot be used. */
export const tidyAt = (s: string) => { const m = /^(https?):\/\/([a-z0-9.-]+)(:\d{1,5})?\/*$/i.exec(s.trim()); return m && (m[1].toLowerCase() === 'https' || OWN.test(m[2].toLowerCase())) ? `${m[1]}://${m[2]}${m[3] ?? ''}`.toLowerCase() : ''; };
export const yesLink = (at: string, code: string) => `groundwork://yes?code=${code}&at=${at}`;
/** Reads the picture on the page, or a link with the same text. Everything else gives nothing. */
export const readYes = (s: string | null | undefined): { at: string; code: string } | null => { const m = /^groundwork:\/\/\/?yes\/?\?code=([^&\s]+)&at=([^&\s]+)$/i.exec(String(s ?? '').trim()), code = m ? tidyCode(m[1]) : '', at = m ? tidyAt(m[2]) : ''; return code && at ? { at, code } : null; };

/* ---- the words, the same in every app ---- */
const WHERE: Record<Near, string> = { phone: 'the network this phone is in', known: 'your account was used there before', inside: 'inside your own network', server: 'the computer that Groundwork runs on', new: 'new for your account' };
/** A request in words. `warn` is what deserves a second look. */
export const inWords = (a: Asked) => ({ title: 'Are you signing in to Groundwork?', device: a.device, place: a.ip ? `${a.ip}, ${WHERE[a.near]}` : 'An unknown address', warn: [a.near === 'new' && 'Your account was not used from this address lately.', a.times > 1 && `You were asked ${a.times} times in the last hour. If that was not you, press No and change your password.`].filter(Boolean).join(' '), ask: 'Type the number that the page shows.', no: 'No, this is not me' });
export const AFTER_NO = 'Nobody was signed in. Somebody may know your password, so change it.';

/* ---- the side of the phone ---- */
export interface Keep { get(): string | null | Promise<string | null>; set(v: string): unknown }
/** What the app hands in. `keep` is one place in the safe storage of the system, readable on this phone only and never in a backup. `make` gives a new Ed25519 pair (`key` is the public half) and `sign` a signature, all as base64url without `=`. */
export interface Tools { keep: Keep; make(): { secret: string; key: string }; sign(text: string, secret: string): string; fetch?: typeof fetch; now?: () => number; /** What this app is called, for the list on the page. */ app: string }
/** One account on one Groundwork. Each has a key of its own, so a server can never use an answer that was meant for another one. `waiting`: the page still has to say that this is the right phone, and shows the same `check`. `gone`: it was removed there. */
export interface Door { id: string; at: string; who: string; email: string; state: 'waiting' | 'on' | 'gone'; check?: string }
export interface Request extends Asked { door: Door; /** When it ends, by the clock of this phone. */ till: number }
interface Kept extends Door { secret: string; /** How far the clock of this phone is behind the one of the server. */ off?: number }
export type Why = 'offline' | 'code' | 'number' | 'over' | 'gone' | 'busy' | 'error';
export class YesError extends Error { why: Why; constructor(why: Why, message: string) { super(message); this.why = why; } }
const WHY: Record<string, Why> = { gone: 'gone', over: 'over', wrong_number: 'number', bad_code: 'code', too_many: 'busy' };

export class YesPhone {
  #t: Tools; #line: Promise<unknown> = Promise.resolve();
  constructor(t: Tools) { this.#t = t; }
  #now() { return (this.#t.now ?? Date.now)(); }
  async #all(): Promise<Kept[]> { const s = await this.#t.keep.get(); if (!s) return []; try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } }
  /** One change after the other. Two at the same moment would lose one of them. */
  #change(f: (l: Kept[]) => Kept[]): Promise<void> { const p = this.#line.then(async () => { await this.#t.keep.set(JSON.stringify(f(await this.#all()))); }); this.#line = p.catch(() => {}); return p; }
  async #send(at: string, path: string, body: unknown): Promise<any> {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 10_000); let r: Response, s = '';
    try { r = await (this.#t.fetch ?? fetch)(at + '/api/yes/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: stop.signal, redirect: 'error' }); s = await r.text(); } catch { throw new YesError('offline', 'No connection to Groundwork. Check it and try again.'); } finally { clearTimeout(t); }
    let j: any = null; try { j = s ? JSON.parse(s) : null; } catch { /* not from Groundwork */ } if (r.ok && j) return j;
    const e = j?.error; if (e?.code === 'clock') throw Object.assign(new YesError('error', e.message), { now: Number(e.fields?.now) }); throw new YesError(WHY[e?.code] ?? 'error', e?.message ?? 'This is not an answer of Groundwork. Try again later.');
  }
  /** Sends something that carries the time. When the clock of this phone is wrong the server says what time it is, and it goes out once more. */
  async #timed(d: Kept, path: string, words: (phone: string, at: number) => string): Promise<any> {
    const go = (off: number) => { const at = Math.round(this.#now() + off); return this.#send(d.at, path, { phone: d.id, at, sig: this.#t.sign(words(d.id, at), d.secret) }); };
    try { return await go(d.off ?? 0); } catch (e) { const now = (e as { now?: number }).now; if (!now) throw e; const off = now - this.#now(); const r = await go(off); await this.#change(l => l.map(x => (x.id === d.id ? { ...x, off } : x))); return r; }
  }
  /** The accounts this phone says yes for. */
  async doors(): Promise<Door[]> { return (await this.#all()).map(bare); }
  /** Adds an account, with what the camera read or with an address and a typed code. The page then shows the same number as `check` and asks whether that is right. */
  async add(from: string | { at: string; code: string }, name: string): Promise<Door> {
    const l = typeof from === 'string' ? readYes(from) : { at: tidyAt(from.at), code: tidyCode(from.code) }; if (!l?.code) throw new YesError('code', 'This is not a code of Groundwork. It has 12 letters and numbers.'); if (!l.at) throw new YesError('code', 'This address is not safe. Use one that starts with https://');
    const { secret, key } = this.#t.make(), n = name.trim().slice(0, 60) || 'Phone', r = await this.#send(l.at, 'phone', { code: l.code, key, name: n, app: this.#t.app, sig: this.#t.sign(joinText(l.code, key, n, this.#t.app), secret) });
    const d: Kept = { id: String(r.id), at: l.at, who: String(r.who), email: String(r.email), state: 'waiting', check: String(r.check), secret }; await this.#change(all => [...all.filter(x => !(x.at === d.at && x.email === d.email && x.state !== 'on')), d]); return bare(d);
  }
  /** Asks every Groundwork whether someone is signing in. Call it every two seconds while the app is on the screen, and once when it comes back. `away` are the ones that did not answer. */
  async look(): Promise<{ asks: Request[]; doors: Door[]; away: string[] }> {
    const l = await this.#all(), asks: Request[] = [], away: string[] = [], now = new Map<string, Partial<Kept>>();
    await Promise.all(l.map(async d => { try { const r = await this.#timed(d, 'open', openText), on = r.state === 'on', next: Partial<Kept> = { state: on ? 'on' : 'waiting', who: String(r.who), email: String(r.email), check: on ? undefined : String(r.check) }; now.set(d.id, next); if (on) for (const a of r.asks as Asked[]) asks.push({ ...a, door: bare({ ...d, ...next }), till: this.#now() + a.left }); } catch (e) { if ((e as YesError).why === 'gone') now.set(d.id, { state: 'gone', check: undefined }); else away.push(d.id); } }));
    const news = l.some(d => { const n = now.get(d.id); return n && (Object.keys(n) as (keyof Kept)[]).some(k => n[k] !== d[k]); });
    // One that never got a yes on the page leaves by itself. One that was taken away there stays in sight, so the person learns of it.
    if (news) await this.#change(all => all.filter(x => !(x.state === 'waiting' && now.get(x.id)?.state === 'gone')).map(x => ({ ...x, ...now.get(x.id) }))); return { asks: asks.sort((a, z) => a.till - z.till), doors: (await this.#all()).map(bare), away };
  }
  /** Yes, with the number from the page. One wrong number ends the request. */
  async yes(a: Request, number: string): Promise<void> { const n = number.trim(); if (!/^[1-9]\d$/.test(n)) throw new YesError('number', 'The number has two digits.'); await this.#answer(a, Number(n)); }
  /** No. The page is told, and the phone is not asked again for an hour. */
  async no(a: Request): Promise<void> { await this.#answer(a, null); }
  async #answer(a: Request, number: number | null) { const d = (await this.#all()).find(x => x.id === a.door.id); if (!d) throw new YesError('gone', 'This phone was removed. Add it again.'); if (number !== null && a.till <= this.#now()) throw new YesError('over', 'The two minutes are over. Ask again on the page.'); await this.#send(d.at, 'answer', { phone: d.id, ask: a.id, number, sig: this.#t.sign(answerText(d.id, a, number), d.secret) }); }
  /** Takes an account off this phone. The key is gone at once; the server is told when it can be reached. */
  async forget(id: string): Promise<{ told: boolean }> { const d = (await this.#all()).find(x => x.id === id); await this.#change(l => l.filter(x => x.id !== id)); if (!d) return { told: true }; try { await this.#timed(d, 'bye', byeText); return { told: true }; } catch (e) { return { told: (e as YesError).why === 'gone' }; } }
}
/** What the app may show and log. The key is not in it. */
const bare = ({ id, at, who, email, state, check }: Door): Door => ({ id, at, who, email, state, ...(check && { check }) });

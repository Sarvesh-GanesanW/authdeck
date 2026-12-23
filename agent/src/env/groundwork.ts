/**
 * Env sets that a Groundwork project carries in place of the git repo (docs/env.md, "Groundwork").
 *
 * A folder is connected to one project of one Groundwork, once, with a code its page shows. From
 * then on the agent keeps a copy of that project's set files in its own folder, laid out like a
 * working tree (`<AuthDeck folder>/env/groundwork/<link>/.authdeck/<set>.env`), so everything that
 * reads, checks and remembers set files works on it unchanged. Before a command or a phone uses a
 * set the copy is brought up to date; a change goes to Groundwork first and into the copy after.
 *
 * Groundwork is trusted exactly as little as a repo: what it sends goes through the same checks,
 * an older file is refused, and it gets the signed, encrypted file and nothing else. The token goes
 * only to the address it came from.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { AgentError } from '../errors';
import { ENV_FILE_EXTENSION, ENV_FOLDER, ENV_LIMITS, ENV_SET_NAME_PATTERN, envFileHash, envJoinRequestPath, readEnvJoinRequest } from '../envcore';
import { readOwnFile, writeOwnFile } from '../ownFile';
import { printableName } from '../pairing';
import type { EnvCommit } from '../protocol';
import { isId } from '../vault/entry';
import { COMMIT_HASH_PATTERN, displayText } from './git';
import type { ProjectRegistry } from './registry';
import { acceptSetText, verifySetText } from './sets';
import { MAX_REQUEST_FILES, readSetFile, setFileLocation, writeSetFile, type RequestFile, type SetFileLocation } from './workTree';

/** In the AuthDeck folder, readable by its owner only: it holds the tokens. */
export const GROUNDWORK_FILE = 'env-groundwork.json';
const CALL_TIMEOUT_MS = 8_000;
/** Several reads in a row (a phone reads the list, then every file) ask Groundwork once. */
export const FRESH_MS = 3_000;
const MAX_SETS = 64;
/** The largest answer is a page of history; a set file with its JSON escapes stays well under it. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
const MAX_LINKS = 64;
const MAX_FOLDERS = 256;
const TOKEN = /^[\x21-\x7e]{8,300}$/;
const PROJECT = /^[A-Za-z][A-Za-z0-9_]{0,19}$/;
const CODE = /^[A-Za-z0-9-]{4,40}$/;

/** One project of one Groundwork this computer may carry sets for. */
export interface GroundworkLink {
  id: string;
  /** With the organisation, without a "/" at the end: "https://work.example.com/acme". */
  address: string;
  project: string;
  projectName: string;
  token: string;
  /** Whose rights the token has. */
  person: string;
}

interface Stored {
  version: 1;
  links: GroundworkLink[];
  /** Project folders on this computer and the link each uses. */
  folders: { folder: string; link: string }[];
}

/** Groundwork said no, or didn't answer. `message` and `hint` are sentences for the person. */
export class GroundworkError extends Error {
  constructor(
    readonly kind: 'offline' | 'unknown' | 'conflict' | 'refused',
    message: string,
    readonly hint = '',
  ) {
    super(message);
    this.name = 'GroundworkError';
  }

  /** The same thing as a device hears it. */
  forDevice(): AgentError {
    if (this.kind === 'conflict') return new AgentError('conflict', 'The set changed in Groundwork since this device read it.', 'Read it again and redo the change.');
    return new AgentError('failed', this.message, this.hint || undefined);
  }
}

export interface GroundworkDeps {
  home: string;
  registry: ProjectRegistry;
  now(): number;
  /** A set or its join requests changed (setId), or the list did (null). */
  setsChanged(setId: string | null): void;
  log(line: string): void;
  computerName: string;
  /** Tests lead the calls to a server of their own. */
  fetch?: typeof fetch;
}

interface Copy {
  /** When Groundwork was last asked with success; 0 for never since the agent started. */
  readAt: number;
  requests: Map<string, RequestFile[]>;
  /** One thing at a time per link, so a slow read never puts back what a change replaced. */
  queue: Promise<unknown>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The address of a Groundwork as it may be used: https, or http on this same computer. Null for anything else. */
export function groundworkAddress(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const own = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && own)) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  const at = url.pathname.replace(/\/+$/, '');
  return at === '' || /^\/[A-Za-z0-9-]+$/.test(at) ? url.origin + at : null;
}

function isLink(value: unknown): value is GroundworkLink {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    /^[a-f0-9]{16}$/.test(value.id) &&
    typeof value.address === 'string' &&
    groundworkAddress(value.address) === value.address &&
    typeof value.project === 'string' &&
    PROJECT.test(value.project) &&
    typeof value.projectName === 'string' &&
    typeof value.token === 'string' &&
    TOKEN.test(value.token) &&
    typeof value.person === 'string'
  );
}

const realFolder = (folder: string): string => {
  try {
    return fs.realpathSync(folder);
  } catch {
    return path.resolve(folder);
  }
};

export class GroundworkSets {
  private links: GroundworkLink[] = [];
  private folders: Stored['folders'] = [];
  private readonly copies = new Map<string, Copy>();

  constructor(private readonly deps: GroundworkDeps) {
    const stored = readOwnFile(deps.home, GROUNDWORK_FILE) as Partial<Stored> | null;
    // A damaged entry is left out: connecting again makes it anew.
    this.links = (Array.isArray(stored?.links) ? stored.links : []).filter(isLink).slice(0, MAX_LINKS);
    const known = new Set(this.links.map((link) => link.id));
    this.folders = (Array.isArray(stored?.folders) ? stored.folders : [])
      .filter((entry) => isObject(entry) && typeof entry.folder === 'string' && typeof entry.link === 'string' && known.has(entry.link))
      .slice(0, MAX_FOLDERS);
  }

  /** Where a link's copy lies. */
  root(link: GroundworkLink): string {
    return path.join(path.resolve(this.deps.home), 'env', 'groundwork', link.id);
  }

  /** The link whose copy lies at `repoRoot`; null for a git working tree. */
  at(repoRoot: string): GroundworkLink | null {
    return this.links.find((link) => this.root(link) === repoRoot) ?? null;
  }

  /** The link a folder, or the nearest folder above it, is connected to. */
  of(folder: string): { link: GroundworkLink; folder: string } | null {
    let here = realFolder(folder);
    for (;;) {
      const entry = this.folders.find((known) => known.folder === here);
      if (entry) return { link: this.links.find((link) => link.id === entry.link)!, folder: here };
      const above = path.dirname(here);
      if (above === here) return null;
      here = above;
    }
  }

  /** The project folder to name on a phone in place of the copy's own: the one asked for, or the first. */
  shownFolder(link: GroundworkLink, asked?: string): string {
    const mine = this.folders.filter((entry) => entry.link === link.id).map((entry) => entry.folder);
    const real = asked === undefined ? null : realFolder(asked);
    return (real && mine.includes(real) ? real : mine[0]) ?? this.root(link);
  }

  /** "https://work.example.com/acme/KIT": what stands where a git set has its remote. */
  remote(link: GroundworkLink): string {
    return `${link.address}/${link.project}`;
  }

  /** Without a code only a project this computer is connected to already can be used for another folder. */
  async connect(input: { folder: string; address: string; project: string; code: string | null }): Promise<GroundworkLink> {
    const address = groundworkAddress(input.address);
    const project = input.project.toUpperCase();
    if (!address || !PROJECT.test(project)) throw new GroundworkError('refused', 'That is not the address of a project in Groundwork.', 'Copy the line from the page Secrets of the project.');
    const folder = realFolder(input.folder);
    let link = this.links.find((known) => known.address === address && known.project === project) ?? null;
    if (input.code !== null) {
      if (!CODE.test(input.code)) throw new GroundworkError('refused', 'That is not a code from Groundwork.', 'Copy the line from the page Secrets of the project.');
      const answer = await this.call(address, null, 'POST', '/secrets/connect', { code: input.code, project, computer: this.deps.computerName });
      const { token, name, person } = answer;
      if (typeof token !== 'string' || !TOKEN.test(token)) throw new GroundworkError('refused', `${new URL(address).host} did not answer like a Groundwork.`);
      const id = crypto.createHash('sha256').update(`${address}\n${project}`).digest('hex').slice(0, 16);
      const before = link;
      link = { id, address, project, projectName: plainText(name) ?? project, token, person: plainText(person) ?? '' };
      if (!before && this.links.length >= MAX_LINKS) throw new GroundworkError('refused', `This computer is connected to ${MAX_LINKS} projects already.`, 'Disconnect one first.');
      if (before) void this.call(address, before.token, 'DELETE', '/secrets/carry').catch(() => {});
      this.links = [...this.links.filter((known) => known.id !== id), link];
    }
    if (!link) throw new GroundworkError('refused', `This computer is not connected to ${project} yet.`, 'Copy the whole line, with its code, from the page Secrets of the project.');
    this.folders = [...this.folders.filter((entry) => entry.folder !== folder), { folder, link: link.id }].slice(-MAX_FOLDERS);
    this.save();
    this.dropUnused();
    await this.refresh(link, 0);
    return link;
  }

  /**
   * The folder goes back to its repo. The last folder of a project ends the connection and its token.
   * Only files that pass the check are given back: the copy holds whatever Groundwork sent last.
   */
  async disconnect(folder: string): Promise<{ link: GroundworkLink; files: { name: string; file: string }[]; refused: string[] } | null> {
    const found = this.of(folder);
    if (!found) return null;
    const { link } = found;
    const files: { name: string; file: string }[] = [];
    const refused: string[] = [];
    for (const name of this.setNames(link)) {
      const location = this.location(link, name);
      const text = readSetFile(location);
      if (text === null) continue;
      if (verifySetText(this.deps.registry, text, location).ok) files.push({ name, file: text });
      else refused.push(name);
    }
    this.folders = this.folders.filter((entry) => entry.folder !== found.folder);
    this.save();
    this.dropUnused();
    return { link, files, refused };
  }

  private dropUnused(): void {
    const used = new Set(this.folders.map((entry) => entry.link));
    const gone = this.links.filter((link) => !used.has(link.id));
    if (gone.length === 0) return;
    for (const link of gone) {
      void this.call(link.address, link.token, 'DELETE', '/secrets/carry').catch(() => this.deps.log(`env: ${link.address} could not be told that this computer left ${link.project}`));
      fs.rmSync(this.root(link), { recursive: true, force: true });
      this.copies.delete(link.id);
    }
    this.links = this.links.filter((link) => used.has(link.id));
    this.save();
    this.deps.setsChanged(null);
  }

  /** Brings every link's copy up to date, for a phone that reads the list. One that doesn't answer keeps its last copy. */
  async refreshAll(): Promise<void> {
    await Promise.all(this.links.map((link) => this.refresh(link).catch((err: unknown) => this.deps.log(`env: ${link.address} (${link.project}): ${(err as Error).message}`))));
  }

  /** Reads what changed since, unless that was a moment ago. Throws GroundworkError. */
  refresh(link: GroundworkLink, maxAgeMs = FRESH_MS): Promise<void> {
    return this.exclusive(link, async (copy) => {
      if (copy.readAt > 0 && Math.abs(this.deps.now() - copy.readAt) < maxAgeMs) return;
      await this.read(link, copy);
    });
  }

  private async read(link: GroundworkLink, copy: Copy): Promise<void> {
    const answer = await this.call(link.address, link.token, 'GET', '/secrets/carry');
    const listed = (Array.isArray(answer.sets) ? answer.sets : []).slice(0, MAX_SETS).filter((set): set is { name: string; hash: string; asks: unknown } => isObject(set) && typeof set.name === 'string' && ENV_SET_NAME_PATTERN.test(set.name) && typeof set.hash === 'string');
    const names = new Set(listed.map((set) => set.name));
    let listChanged = false;
    for (const name of this.setNames(link)) {
      if (names.has(name)) continue;
      fs.rmSync(this.location(link, name).path, { force: true });
      copy.requests.delete(name);
      listChanged = true;
    }
    for (const set of listed) {
      const location = this.location(link, set.name);
      const before = readSetFile(location);
      const isNew = before === null || envFileHash(before) !== set.hash;
      let text = before;
      if (isNew) {
        const { file } = await this.call(link.address, link.token, 'GET', `/secrets/carry/${set.name}`);
        if (typeof file !== 'string' || file.length > ENV_LIMITS.fileBytes) throw new GroundworkError('refused', `${new URL(link.address).host} sent something that is not a set.`);
        writeSetFile(location, file);
        text = file;
      }
      // Remembered and shown to devices only once it checks out, like a file a command named.
      const checked = acceptSetText(this.deps.registry, text!, location);
      if (checked.ok && this.deps.registry.learn({ path: location.path, repoRoot: location.repoRoot, remote: shownRemote(this.remote(link)), setId: checked.set.file.header.set, name: set.name }, this.deps.now())) listChanged = true;
      const setId = checked.ok ? checked.set.file.header.set : checked.setId;
      const requests = setId === null ? [] : checkedRequests(set.asks, setId);
      const asked = JSON.stringify(requests) !== JSON.stringify(copy.requests.get(set.name) ?? []);
      copy.requests.set(set.name, requests);
      if (isNew || asked) this.deps.setsChanged(setId);
    }
    copy.readAt = this.deps.now();
    if (listChanged) this.deps.setsChanged(null);
  }

  /** The join requests waiting for one set, as Groundwork listed them. */
  requests(location: SetFileLocation): RequestFile[] {
    const link = this.at(location.repoRoot);
    return link ? (this.copies.get(link.id)?.requests.get(location.setName) ?? []) : [];
  }

  /**
   * Sends a change: a whole new file on top of `base` (null for a new set), and join requests it
   * settles. The caller has checked the file. Only what Groundwork took lands in the copy.
   */
  send(location: SetFileLocation, change: { base: string | null; file?: string; removeRequests?: string[] }): Promise<void> {
    const link = this.linkAt(location);
    return this.exclusive(link, async (copy) => {
      const remove = (change.removeRequests ?? []).map((relPath) => path.posix.basename(relPath, '.json'));
      try {
        await this.call(link.address, link.token, 'PUT', `/secrets/carry/${location.setName}`, { base: change.base, ...(change.file === undefined ? {} : { file: change.file }), remove });
      } catch (err) {
        // The copy is behind: the next read gets the newer file.
        if (err instanceof GroundworkError && err.kind === 'conflict') copy.readAt = 0;
        throw err;
      }
      if (change.file !== undefined) writeSetFile(location, change.file);
      if (remove.length > 0) copy.requests.set(location.setName, (copy.requests.get(location.setName) ?? []).filter((file) => !change.removeRequests!.includes(file.relPath)));
    });
  }

  /** Sends a signed request to join. */
  ask(location: SetFileLocation, relPath: string, text: string): Promise<void> {
    const link = this.linkAt(location);
    return this.exclusive(link, async (copy) => {
      await this.call(link.address, link.token, 'PUT', `/secrets/carry/${location.setName}/ask`, { text });
      copy.requests.set(location.setName, [{ relPath, text }, ...(copy.requests.get(location.setName) ?? []).filter((file) => file.relPath !== relPath)]);
    });
  }

  /** The versions Groundwork kept, newest first, in the shape of git's history. A page that isn't whole is an error. */
  async history(location: SetFileLocation, before: string | null): Promise<{ commits: EnvCommit[]; more: boolean }> {
    const link = this.linkAt(location);
    const answer = await this.call(link.address, link.token, 'GET', `/secrets/carry/${location.setName}/history${before ? `?before=${before}` : ''}`);
    const list = answer.commits;
    if (!Array.isArray(list) || typeof answer.more !== 'boolean') throw unreadable(link);
    const commits = list.map((entry: unknown): EnvCommit => {
      if (!isObject(entry) || typeof entry.commit !== 'string' || !COMMIT_HASH_PATTERN.test(entry.commit) || !Number.isSafeInteger(entry.time) || typeof entry.file !== 'string') throw unreadable(link);
      return { commit: entry.commit, time: entry.time as number, author: displayText(String(entry.author ?? '')), subject: displayText(String(entry.subject ?? '')), file: entry.file };
    });
    if (answer.more && commits.length === 0) throw unreadable(link);
    return { commits, more: answer.more };
  }

  private linkAt(location: SetFileLocation): GroundworkLink {
    const link = this.at(location.repoRoot);
    if (!link) throw new GroundworkError('unknown', 'This folder is not connected to Groundwork any more.', 'Run authdeck env connect with a line from the page Secrets of the project.');
    return link;
  }

  private location(link: GroundworkLink, name: string): SetFileLocation {
    const root = this.root(link);
    return setFileLocation(root, path.join(root, ENV_FOLDER, `${name}${ENV_FILE_EXTENSION}`))!;
  }

  private setNames(link: GroundworkLink): string[] {
    let entries: string[];
    try {
      entries = fs.readdirSync(path.join(this.root(link), ENV_FOLDER));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    return entries.filter((entry) => entry.endsWith(ENV_FILE_EXTENSION)).map((entry) => entry.slice(0, -ENV_FILE_EXTENSION.length)).filter((name) => ENV_SET_NAME_PATTERN.test(name)).sort();
  }

  private exclusive<T>(link: GroundworkLink, run: (copy: Copy) => Promise<T>): Promise<T> {
    let copy = this.copies.get(link.id);
    if (!copy) this.copies.set(link.id, (copy = { readAt: 0, requests: new Map(), queue: Promise.resolve() }));
    const mine = copy;
    const done = mine.queue.then(() => run(mine));
    mine.queue = done.catch(() => {});
    return done;
  }

  private save(): void {
    writeOwnFile(this.deps.home, GROUNDWORK_FILE, { version: 1, links: this.links, folders: this.folders } satisfies Stored);
  }

  /** One call to the address of a link. The token never goes anywhere else: redirects are refused. */
  private async call(address: string, token: string | null, method: string, at: string, body?: unknown): Promise<Record<string, unknown>> {
    const host = new URL(address).host;
    let status: number;
    let text: string;
    try {
      const response = await (this.deps.fetch ?? fetch)(`${address}/api${at}`, {
        method,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      status = response.status;
      text = await limitedText(response);
    } catch (err) {
      this.deps.log(`env: ${host} did not answer (${(err as Error).name})`);
      throw new GroundworkError('offline', `${host} did not answer.`, 'Look whether Groundwork opens in a browser on this computer, then try again.');
    }
    let answer: unknown;
    try {
      answer = text === '' ? {} : JSON.parse(text);
    } catch {
      throw new GroundworkError('refused', `${host} did not answer like a Groundwork.`, 'Check the address.');
    }
    if (!isObject(answer)) throw new GroundworkError('refused', `${host} did not answer like a Groundwork.`, 'Check the address.');
    if (status >= 200 && status < 300) return answer;
    const said = isObject(answer.error) ? plainText(answer.error.message) : null;
    if (status === 409) throw new GroundworkError('conflict', said ?? 'The set changed in Groundwork.', 'Run this again.');
    if (status === 401 && token) throw new GroundworkError('unknown', 'Groundwork does not know this computer any more.', 'Open the page Secrets of the project, click Connect a computer and run the line it shows.');
    if (status >= 500) throw new GroundworkError('offline', `${host} had a problem.`, 'Try again in a minute.');
    throw new GroundworkError('refused', said ?? `${host} said no.`);
  }
}

/** The address without its scheme, as a git remote is shown to a device. */
function shownRemote(remote: string): string {
  return remote.replace(/^https?:\/\//, '');
}

function unreadable(link: GroundworkLink): GroundworkError {
  return new GroundworkError('refused', `${new URL(link.address).host} did not send the whole history of this set, so it can't be checked.`);
}

/** Requests that check out for this set, as files with the path a repo would give them. */
function checkedRequests(asks: unknown, setId: string): RequestFile[] {
  const files: RequestFile[] = [];
  for (const ask of Array.isArray(asks) ? asks.slice(0, MAX_REQUEST_FILES) : []) {
    if (!isObject(ask) || !isId(ask.member) || typeof ask.text !== 'string') continue;
    const relPath = envJoinRequestPath(ask.member);
    if (readEnvJoinRequest(ask.text, { set: setId, path: relPath }).ok) files.push({ relPath, text: ask.text });
  }
  return files;
}

function plainText(value: unknown): string | null {
  return typeof value === 'string' ? printableName(value.slice(0, 1000)).slice(0, 300) || null : null;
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

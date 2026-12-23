/**
 * The deck for websites, in the agent: keeps the keys phones and tablets share, shows a website what
 * it may see of them, presses a key that exists, and runs the two fixed recipes for projects.
 * server.ts lets a website call only what websites.ts allows before anything gets here.
 */
import type { ActionRunner } from '../actions/runner';
import { summarizeAction } from '../actions/summary';
import { describeActivity } from '../activity';
import type { AppCatalog } from '../apps/catalog';
import type { AgentConfig } from '../config';
import { AgentError, PlainError, badRequest, toProtocolError } from '../errors';
import type { ActionFailure, ActivitySummary, AgentEventListener } from '../events';
import type { IconService } from '../icons/service';
import { readOwnFile, removeOwnFile, writeOwnFile } from '../ownFile';
import { allowedWebsites, printableName } from '../pairing';
import type { AppIcon, DeckMethod, DeckMethods, DeckPageView, DeckPressResult, DeckRun, Platform, SharedKey, SharedPage } from '../protocol';
import { RateLimiter, type RateLimit } from '../rateLimit';
import type { WorkRecipes } from '../work/recipes';
import { isLoopbackOrigin } from '../websites';
import { checkedPages, keyView, pressesKeys, publicId, runsCommand, stepsOf } from './pages';
import type { DeckLinkPort, DeckPeer } from './peers';
import type { SiteKeys } from './siteKeys';

const DECK_FILE = 'deck.json';
const MAX_ICON_KEYS = 48;
/** How long the question on the computer waits for an answer. */
export const ASK_TIMEOUT_MS = 60_000;
/** After "No", the same website can't bring the question back at once. */
export const ASK_PAUSE_MS = 15_000;

/** Per website (all its browsers together) or per device. */
export const PRESS_RATE: RateLimit = { burst: 12, refillMs: 500 };
export const READ_RATE: RateLimit = { burst: 60, refillMs: 250 };
export const SHARE_RATE: RateLimit = { burst: 20, refillMs: 1000 };
export const WORK_RATE: RateLimit = { burst: 8, refillMs: 3000 };

/** What the agent asks in its own window before a marked key runs for a website. */
export interface PressQuestion {
  site: string;
  /** The key's own name. */
  key: string;
  /** What it does, in the agent's words: "Command in terminal", "npm run dev". */
  title: string;
  detail: string;
  /** Aborted when nobody answered in time, or the website was taken away; the window then goes away by itself. */
  signal: AbortSignal;
}

/** True only when the person at the computer said yes. */
export type AskHere = (question: PressQuestion) => Promise<boolean>;

/** A key that runs a command, as the agent's own window lists it. */
export interface CommandKey {
  id: string;
  label: string;
  page: string;
  from: string;
  command: string;
  asks: boolean;
  /** The mark was set on the phone: it can only be taken away there. */
  askedByDevice: boolean;
}

export interface DeckAgentDeps {
  home: string;
  platform: Platform;
  /** agent.json as last read or written. */
  config: () => AgentConfig;
  catalog: AppCatalog;
  icons: IconService;
  runner: ActionRunner;
  work: WorkRecipes;
  siteKeys: SiteKeys;
  /** Without a window to ask in, a marked key is refused. */
  ask?: AskHere;
  log: (line: string) => void;
  emit: AgentEventListener;
  now?: () => number;
  /** Defaults to ASK_TIMEOUT_MS (tests pass a short one). */
  askTimeoutMs?: number;
}

/** What server.ts calls. */
export interface DeckLinkHandler {
  bind(port: DeckLinkPort): void;
  handleLink(peer: DeckPeer, method: DeckMethod, params: Record<string, unknown>): Promise<unknown>;
}

interface Placed {
  id: string;
  deviceId: string;
  page: SharedPage;
  key: SharedKey;
}

/** A page as it is shared, with the id of each of its keys. */
interface ShownPage {
  id: string;
  deviceId: string;
  page: SharedPage;
  ids: (string | null)[];
}

/** The one question that may stand open on the computer. */
interface OpenQuestion {
  peer: DeckPeer;
  /** Takes it back: nobody may answer it anymore. */
  drop(): void;
}

interface Limits {
  press: RateLimiter;
  read: RateLimiter;
  share: RateLimiter;
  work: RateLimiter;
}

export class DeckAgent implements DeckLinkHandler {
  private shares = new Map<string, SharedPage[]>();
  private placed = new Map<string, Placed>();
  private shown: ShownPage[] = [];
  private readonly runs = new Map<string, DeckRun>();
  private readonly busy = new Set<string>();
  private readonly limits = new Map<string, Limits>();
  private readonly pausedSites = new Map<string, number>();
  private question: OpenQuestion | null = null;
  /** Keys a website pressed that are still sending keys to the computer. */
  private pressing = 0;
  private port: DeckLinkPort = { peers: () => [], nextActionId: () => 0 };
  private readonly now: () => number;
  private seen = '';
  private wasWanted: boolean;

  constructor(private readonly deps: DeckAgentDeps) {
    this.now = deps.now ?? Date.now;
    this.wasWanted = this.wanted();
    this.load();
    this.seen = this.signature();
  }

  bind(port: DeckLinkPort): void {
    this.port = port;
  }

  /** Whether any website may show the deck; otherwise no keys are kept on this computer. */
  wanted(): boolean {
    const config = this.deps.config();
    return allowedWebsites(config).length > 0 || (config.websiteDevices ?? []).length > 0;
  }

  /** agent.json changed: forget what is no longer needed and tell everyone who shows it. */
  settingsChanged(): void {
    const signature = this.signature();
    if (signature === this.seen) return;
    this.seen = signature;
    this.deps.siteKeys.settingsChanged();
    if (this.question && !this.mayPress(this.question.peer)) this.question.drop();
    const wanted = this.wanted();
    const paired = new Set(this.deps.config().devices.map((d) => d.deviceId));
    const kept = new Map([...this.shares].filter(([deviceId]) => wanted && paired.has(deviceId)));
    if (kept.size !== this.shares.size) this.replaceShares(kept);
    if (wanted !== this.wasWanted) {
      this.wasWanted = wanted;
      for (const peer of this.port.peers()) if (peer.shares && peer.site === null) peer.send('deck.wanted', { wanted });
    }
    this.changed();
  }

  /** The keys that run commands, for the agent's window. Never sent to anyone. */
  commandKeys(): CommandKey[] {
    const marked = new Set(this.deps.config().askFirst ?? []);
    return [...this.placed.values()]
      .filter(({ key }) => runsCommand(key.action))
      .map(({ id, deviceId, page, key }) => ({
        id,
        label: key.label || 'Command',
        page: page.name,
        from: this.nameOf(deviceId),
        command: describeActivity(commandOf(key), this.deps.platform, this.appName).detail,
        asks: key.ask === true || marked.has(id),
        askedByDevice: key.ask === true,
      }));
  }

  async handleLink(peer: DeckPeer, method: DeckMethod, params: Record<string, unknown>): Promise<unknown> {
    const limits = this.limitsFor(peer.site ?? peer.deviceId);
    const take = (limiter: RateLimiter) => {
      if (!limiter.tryTake()) throw new PlainError('rate_limited', 'That was too much at once. Wait a moment and try again.');
    };
    switch (method) {
      case 'deck.share':
        take(limits.share);
        return this.share(peer, params.pages);
      case 'deck.list':
        take(limits.read);
        peer.listens = true;
        return { pages: this.pages() } satisfies DeckMethods['deck.list']['result'];
      case 'deck.icons':
        take(limits.read);
        return { icons: await this.icons(params.keys) } satisfies DeckMethods['deck.icons']['result'];
      case 'deck.press':
        take(limits.press);
        return this.press(peer, params.key);
      case 'deck.offer':
        take(limits.share);
        // Only for a website's own session: the address the agent will call is the one it came from.
        if (peer.site === null) throw badRequest('Only a website offers keys.');
        return this.deps.siteKeys.offer(peer.site, params);
      case 'work.folders':
        take(limits.read);
        return { folders: await this.deps.work.folders() } satisfies DeckMethods['work.folders']['result'];
      case 'work.start': {
        take(limits.work);
        if (peer.site !== null) this.refuseWhileAsking();
        const { folder, branch } = this.deps.work.checked(params);
        return this.recorded(peer, { title: 'Start work', detail: `${branch} in ${folder.name}` }, `start work on ${branch}`, () => this.deps.work.start(folder, branch));
      }
      case 'work.wrap': {
        take(limits.work);
        const { folder, branch } = this.deps.work.checked(params);
        return this.recorded(peer, { title: 'Wrap up', detail: `${branch} in ${folder.name}` }, `wrap up ${branch}`, () => this.deps.work.wrap(folder, branch, peer.site !== null));
      }
      default:
        throw badRequest(`"${String(method)}" is not a method this agent knows. Update the AuthDeck agent on the computer.`);
    }
  }

  private share(peer: DeckPeer, pages: unknown): DeckMethods['deck.share']['result'] {
    // websites.ts refuses this for a website already; a key must never come from one.
    if (peer.site !== null) throw new PlainError('not_allowed', 'A website cannot change keys.');
    peer.shares = true;
    if (pages === null || pages === undefined) return { wanted: this.wanted() };
    const checked = checkedPages(pages);
    if (!this.wanted()) return { wanted: false };
    if (JSON.stringify(this.shares.get(peer.deviceId)) === JSON.stringify(checked)) return { wanted: true };
    this.replaceShares(new Map([...this.shares, [peer.deviceId, checked]]));
    this.changed();
    return { wanted: true };
  }

  private pages(): DeckPageView[] {
    const marked = new Set(this.deps.config().askFirst ?? []);
    const views: DeckPageView[] = [];
    for (const { id: pageId, deviceId, page, ids } of this.shown) {
      const slots = page.slots.map((key, at) => {
        const id = ids[at];
        return key === null || !id ? null : keyView(id, key, key.ask === true || marked.has(id), this.runs.get(id) ?? null);
      });
      if (slots.some((slot) => slot !== null)) views.push({ id: pageId, name: page.name, from: this.nameOf(deviceId), slots });
    }
    return views;
  }

  private async icons(keys: unknown): Promise<Record<string, AppIcon | null>> {
    if (!Array.isArray(keys) || keys.length > MAX_ICON_KEYS || keys.some((key) => typeof key !== 'string')) throw new PlainError('bad_request', `Ask for the pictures of at most ${MAX_ICON_KEYS} keys at a time.`);
    const found = (keys as string[]).map((id) => this.placed.get(id)).filter((p): p is Placed => p !== undefined);
    const appOf = (p: Placed) => (p.key.icon.kind === 'app' ? p.key.icon.appId : null);
    const apps = new Map(await Promise.all([...new Set(found.map(appOf).filter((id): id is string => id !== null))].map(async (id) => [id, await this.deps.catalog.get(id)] as const)));
    const icons = apps.size > 0 ? await this.deps.icons.icons(apps) : {};
    return Object.fromEntries(found.map((p) => [p.id, icons[appOf(p) ?? ''] ?? null]));
  }

  /** Runs the stored key. Whatever else came with the request is not looked at. */
  private async press(peer: DeckPeer, id: unknown): Promise<DeckPressResult> {
    const placed = typeof id === 'string' ? this.placed.get(id) : undefined;
    if (!placed) throw new PlainError('not_found', 'This key is not on the deck anymore.');
    if (peer.site !== null) this.refuseWhileAsking();
    if (this.busy.has(placed.id)) throw new PlainError('rate_limited', 'This key is still running.');
    this.busy.add(placed.id);
    try {
      const { key, page } = placed;
      const activity = describeActivity(key.action, this.deps.platform, this.appName);
      return await this.recorded(peer, { title: key.label || activity.title, detail: activity.detail }, summarizeAction(key.action), async () => {
        if (peer.site !== null && (key.ask === true || (this.deps.config().askFirst ?? []).includes(placed.id))) {
          await this.askHere(peer, { site: peer.site, key: key.label || activity.title, title: activity.title, detail: this.everyStep(key) });
        }
        const counts = peer.site !== null && pressesKeys(key.action);
        if (counts) this.pressing += 1;
        try {
          return await this.runKey(placed.id, () => this.deps.runner.run({ action: key.action, ...(page.cwd ? { cwd: page.cwd } : {}) }, { website: peer.site !== null }));
        } finally {
          if (counts) this.pressing -= 1;
        }
      });
    } finally {
      this.busy.delete(placed.id);
    }
  }

  private async runKey(id: string, run: () => Promise<DeckPressResult>): Promise<DeckPressResult> {
    const at = this.now();
    this.setRun(id, { state: 'running', at });
    try {
      const { durationMs, exitCode, output } = await run();
      this.setRun(id, { state: exitCode === undefined || exitCode === 0 ? 'ok' : 'failed', at, durationMs, ...(exitCode !== undefined ? { exitCode } : {}) });
      // A note names apps and paths, so it isn't passed on.
      return { durationMs, ...(exitCode !== undefined ? { exitCode } : {}), ...(output !== undefined ? { output } : {}) };
    } catch (err) {
      this.setRun(id, { state: 'failed', at, durationMs: this.now() - at });
      throw err;
    }
  }

  /** Whether the browser is still paired and its website still allowed. */
  private mayPress(peer: DeckPeer): boolean {
    const config = this.deps.config();
    const paired = (config.websiteDevices ?? []).some((d) => d.deviceId === peer.deviceId && d.site === peer.site);
    return paired && peer.site !== null && (isLoopbackOrigin(peer.site) || allowedWebsites(config).includes(peer.site));
  }

  /** While the question stands open no website does anything here: a key could press its button. */
  private refuseWhileAsking(): void {
    if (this.question) throw new PlainError('refused', 'The computer is already asking about a key. Until that is answered, no website can do anything here.');
  }

  private async askHere(peer: DeckPeer, question: Omit<PressQuestion, 'signal'>): Promise<void> {
    if (!this.deps.ask) throw new PlainError('refused', 'This key asks on the computer first, and AuthDeck Agent has no window open there to ask in.');
    if (this.pressing > 0) throw new PlainError('refused', 'Another key is still pressing keys on the computer. Try again in a moment.');
    const paused = this.pausedSites.get(question.site) ?? 0;
    if (this.now() < paused) throw new PlainError('refused', 'Somebody said no on the computer a moment ago. Wait a little and try again.');
    const over = new AbortController();
    let timer: NodeJS.Timeout | null = null;
    try {
      const noAnswer = new Promise<'late' | 'gone'>((resolve) => {
        const end = (why: 'late' | 'gone') => {
          resolve(why);
          over.abort();
        };
        timer = setTimeout(() => end('late'), this.deps.askTimeoutMs ?? ASK_TIMEOUT_MS);
        this.question = { peer, drop: () => end('gone') };
      });
      const answer = await Promise.race([noAnswer, this.deps.ask({ ...question, signal: over.signal })]);
      if (answer === 'gone' || !this.mayPress(peer)) throw new PlainError('not_allowed', 'This website is not connected with the computer anymore.');
      if (answer === true) return;
      this.pausedSites.set(question.site, this.now() + ASK_PAUSE_MS);
      throw new PlainError('refused', answer === 'late' ? 'Nobody answered on the computer.' : 'Somebody said no on the computer.');
    } finally {
      if (timer) clearTimeout(timer);
      this.question = null;
    }
  }

  /** Puts what was asked for in the agent's list of what ran, with the website, and how it ended. */
  private async recorded<T extends object>(peer: DeckPeer, activity: ActivitySummary, summary: string, work: () => Promise<T>): Promise<T> {
    const started = this.now();
    const actionId = this.port.nextActionId();
    const who = peer.site === null ? peer.deviceName : `${peer.site} (${peer.deviceName})`;
    this.deps.emit({ type: 'action.started', actionId, deviceName: peer.deviceName, at: started, ...activity, ...(peer.site !== null ? { site: peer.site } : {}) });
    try {
      const result = await work();
      const durationMs = this.now() - started;
      const exitCode = (result as { exitCode?: number }).exitCode;
      this.log(`${who}  ${summary}  ok  ${durationMs} ms`);
      this.deps.emit({ type: 'action.finished', actionId, ok: true, durationMs, ...(exitCode !== undefined ? { exitCode } : {}) });
      return result;
    } catch (err) {
      const durationMs = this.now() - started;
      const error = toProtocolError(err);
      this.log(`${who}  ${summary}  error ${error.code}: ${error.message}  ${durationMs} ms`);
      const failure: ActionFailure = err instanceof AgentError && err.permission ? { ...error, permission: err.permission } : error;
      this.deps.emit({ type: 'action.finished', actionId, ok: false, durationMs, failure });
      throw err;
    }
  }

  private log(line: string): void {
    this.deps.log(`[${new Date().toTimeString().slice(0, 8)}] ${line}`.replace(/[\p{Cc}\p{Cf}]/gu, ' '));
  }

  /** What the whole key does, a line for each step, so nobody says yes to "3 steps". */
  private everyStep(key: SharedKey): string {
    const steps = stepsOf(key.action).map((step) => describeActivity(step, this.deps.platform, this.appName));
    return steps.length === 1 ? steps[0]!.detail : steps.map((step) => `${step.title}: ${step.detail}`).join('\n');
  }

  private setRun(id: string, last: DeckRun): void {
    this.runs.set(id, last);
    for (const peer of this.port.peers()) if (peer.listens) peer.send('deck.state', { key: id, last });
  }

  private changed(): void {
    for (const peer of this.port.peers()) if (peer.listens) peer.send('deck.changed', {});
    this.deps.emit({ type: 'websites.changed' });
  }

  private readonly appName = (id: string) => this.deps.catalog.snapshot().find((app) => app.entry.id === id)?.entry.name;

  private nameOf(deviceId: string): string {
    return printableName(this.deps.config().devices.find((d) => d.deviceId === deviceId)?.deviceName ?? 'A device');
  }

  private limitsFor(who: string): Limits {
    let limits = this.limits.get(who);
    if (!limits) {
      limits = { press: new RateLimiter(PRESS_RATE, this.now), read: new RateLimiter(READ_RATE, this.now), share: new RateLimiter(SHARE_RATE, this.now), work: new RateLimiter(WORK_RATE, this.now) };
      this.limits.set(who, limits);
    }
    return limits;
  }

  /** What in agent.json changes what a deck shows. */
  private signature(): string {
    const config = this.deps.config();
    return JSON.stringify([this.wanted(), config.websites, config.websiteDevices?.map((d) => d.deviceId), config.devices.map((d) => [d.deviceId, d.deviceName]), config.projectFolders, config.askFirst]);
  }

  private replaceShares(shares: Map<string, SharedPage[]>): void {
    this.setShares(shares);
    try {
      if (shares.size === 0) removeOwnFile(this.deps.home, DECK_FILE);
      else writeOwnFile(this.deps.home, DECK_FILE, { version: 1, shares: [...shares].map(([deviceId, pages]) => ({ deviceId, pages })) });
    } catch (err) {
      this.log(`could not save the shared keys: ${(err as Error).message}`);
    }
  }

  private setShares(shares: Map<string, SharedPage[]>): void {
    this.shares = shares;
    this.placed = new Map();
    this.shown = [];
    for (const [deviceId, pages] of shares) {
      for (const page of pages) {
        const ids = page.slots.map((key) => {
          if (key === null) return null;
          let id = publicId(deviceId, 'key', key.id);
          // The app gives every key an id of its own. Should one come twice, each still runs only itself.
          for (let again = 2; this.placed.has(id); again++) id = publicId(deviceId, 'key', `${key.id} ${again}`);
          this.placed.set(id, { id, deviceId, page, key });
          return id;
        });
        this.shown.push({ id: publicId(deviceId, 'page', page.id), deviceId, page, ids });
      }
    }
    for (const id of this.runs.keys()) if (!this.placed.has(id)) this.runs.delete(id);
  }

  /** What was saved, checked again as if it came from the device; keys no website may show are deleted. */
  private load(): void {
    const stored = readOwnFile(this.deps.home, DECK_FILE) as { shares?: unknown } | null;
    if (stored === null) return;
    const paired = new Set(this.deps.config().devices.map((d) => d.deviceId));
    const shares = new Map<string, SharedPage[]>();
    for (const share of this.wanted() && Array.isArray(stored.shares) ? stored.shares : []) {
      const { deviceId, pages } = (share ?? {}) as { deviceId?: unknown; pages?: unknown };
      if (typeof deviceId !== 'string' || !paired.has(deviceId)) continue;
      try {
        shares.set(deviceId, checkedPages(pages));
      } catch {
        // Damaged: the device shares its keys again when it connects.
      }
    }
    if (shares.size === 0) this.replaceShares(shares);
    else this.setShares(shares);
  }
}

/** The step that runs a command, so the window shows the command and not "3 steps". */
function commandOf(key: SharedKey): SharedKey['action'] {
  return key.action.type === 'macro' ? (key.action.steps.find((step) => step.action.type === 'command')?.action ?? key.action) : key.action;
}

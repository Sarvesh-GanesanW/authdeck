/**
 * What the agent's window can do about websites. Nothing here can be reached over the link: a
 * website is added, a PIN is shown and a folder is chosen only by the person at this computer.
 */
import type { AppCatalog } from '../apps/catalog';
import type { AgentConfig, ProjectFolder } from '../config';
import { MAX_BROWSERS_PER_WEBSITE, allowedWebsites, type PairingWindow } from '../pairing';
import { BadWebsite, MAX_WEBSITES, websiteAddress } from '../websites';
import { addProjectFolder, checkedProjectFolder, installedEditors } from '../work/recipes';
import type { CommandKey } from './deckAgent';

/** Websites that knocked and weren't on the list: shown for this long, at most this many. */
const REFUSED_SHOWN_MS = 10 * 60_000;
const MAX_REFUSED = 3;
/** Marks kept for keys that are not shared right now; they come back with the key. */
const MAX_MARKS = 2000;

export interface WebsiteView {
  origin: string;
  browsers: { deviceId: string; name: string; pairedAt: string; lastSeenAt: string }[];
  /** How many keys of its own it has put on the phone. */
  phoneKeys: number;
}

export interface WebsitesView {
  websites: WebsiteView[];
  /** Asked to be let in during the last minutes, newest first. */
  asked: string[];
  folders: ProjectFolder[];
  editors: { id: string; name: string }[];
  commandKeys: CommandKey[];
}

export interface WebsiteControlDeps {
  config: () => AgentConfig;
  update: (change: (config: AgentConfig) => void) => AgentConfig;
  catalog: AppCatalog;
  commandKeys: () => CommandKey[];
  phoneKeys: (site: string) => number;
  openPairing: (site: string) => PairingWindow;
  closePairing: () => void;
  /** Cuts off browsers that are no longer paired. */
  dropUnpaired: () => void;
  changed: () => void;
  now?: () => number;
}

export class WebsiteControl {
  private readonly knocks = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly deps: WebsiteControlDeps) {
    this.now = deps.now ?? Date.now;
  }

  view(): WebsitesView {
    const config = this.deps.config();
    const listed = allowedWebsites(config);
    const browsers = config.websiteDevices ?? [];
    // Browsers of pages on this computer (localhost) have no entry on the list; they are shown all the same.
    const sites = [...new Set([...listed, ...browsers.map((b) => b.site!)])];
    return {
      websites: sites.map((origin) => ({
        origin,
        browsers: browsers.filter((b) => b.site === origin).slice(-MAX_BROWSERS_PER_WEBSITE).map((b) => ({ deviceId: b.deviceId, name: b.deviceName, pairedAt: b.pairedAt, lastSeenAt: b.lastSeenAt })),
        phoneKeys: this.deps.phoneKeys(origin),
      })),
      asked: this.asked().filter((origin) => !listed.includes(origin)),
      folders: config.projectFolders ?? [],
      editors: installedEditors(this.deps.catalog.snapshot()),
      commandKeys: this.deps.commandKeys(),
    };
  }

  /** Puts a website on the list. `typed` is what a person typed or confirmed; throws a sentence for them. */
  add(typed: string): string {
    const origin = websiteAddress(typed);
    this.deps.update((config) => {
      const listed = config.websites ?? [];
      if (listed.some((w) => w.origin === origin)) return;
      if (listed.length >= MAX_WEBSITES) throw new BadWebsite(`The list is full (${MAX_WEBSITES} websites). Take one away first.`);
      config.websites = [...listed, { origin, addedAt: new Date(this.now()).toISOString() }];
    });
    this.knocks.delete(origin);
    this.deps.changed();
    return origin;
  }

  /** Takes a website off the list: its browsers are forgotten and cut off at once, and its PIN stops working. */
  remove(origin: string): void {
    const config = this.deps.update((latest) => {
      latest.websites = (latest.websites ?? []).filter((w) => w.origin !== origin);
      latest.websiteDevices = (latest.websiteDevices ?? []).filter((d) => d.site !== origin);
    });
    this.deps.dropUnpaired();
    if (config.pairingFor === origin) this.deps.closePairing();
    this.deps.changed();
  }

  /** Forgets one browser of a website and cuts it off at once; the others stay. */
  removeBrowser(deviceId: string): void {
    this.deps.update((config) => (config.websiteDevices = (config.websiteDevices ?? []).filter((d) => d.deviceId !== deviceId)));
    this.deps.dropUnpaired();
    this.deps.changed();
  }

  /** Opens pairing for one website on the list and returns the PIN to show. */
  showPin(origin: string): PairingWindow {
    if (!allowedWebsites(this.deps.config()).includes(origin)) throw new BadWebsite('This website is not on the list.');
    return this.deps.openPairing(origin);
  }

  async addFolder(folder: string): Promise<void> {
    const checked = await checkedProjectFolder(folder);
    this.deps.update((config) => addProjectFolder(config, checked));
  }

  removeFolder(number: number): void {
    this.deps.update((config) => (config.projectFolders = (config.projectFolders ?? []).filter((f) => f.number !== number)));
  }

  /** The editor Start work opens a folder in; null for the first one found. */
  setEditor(number: number, editorId: string | null): void {
    this.deps.update((config) => {
      const folder = config.projectFolders?.find((f) => f.number === number);
      if (!folder) return;
      if (editorId === null) delete folder.editorId;
      else folder.editorId = editorId;
    });
  }

  /** "Ask here first" for a key that runs a command. */
  setAskFirst(keyId: string, asks: boolean): void {
    this.deps.update((config) => {
      const others = (config.askFirst ?? []).filter((id) => id !== keyId);
      config.askFirst = (asks ? [...others, keyId] : others).slice(-MAX_MARKS);
    });
  }

  /** A website that isn't on the list knocked from a browser here: the window offers it to be confirmed. */
  refused(origin: string): void {
    const known = this.knocks.has(origin);
    this.knocks.delete(origin);
    this.knocks.set(origin, this.now());
    while (this.knocks.size > MAX_REFUSED) this.knocks.delete(this.knocks.keys().next().value!);
    if (!known) this.deps.changed();
  }

  private asked(): string[] {
    for (const [origin, at] of this.knocks) if (this.now() - at > REFUSED_SHOWN_MS) this.knocks.delete(origin);
    return [...this.knocks.keys()].reverse();
  }
}

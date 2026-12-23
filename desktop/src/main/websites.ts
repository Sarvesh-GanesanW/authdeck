/**
 * What the window does about websites: every change to the list is confirmed in a dialog of this
 * app, and a marked key asks here before it runs. No page can reach any of it.
 */
import type { MessageBoxOptions } from 'electron';
import type { WebsiteControl } from '../../../agent/src/deck/control';
import type { PressQuestion } from '../../../agent/src/deck/deckAgent';
import { printableName } from '../../../agent/src/pairing';
import { websiteAddress } from '../../../agent/src/websites';

/** The most of a command a question shows; more would push the buttons off a small screen. */
const MAX_QUESTION_CHARS = 900;
/** A yes sooner than this was a click on its way to something else: the website chooses when the question appears. */
const TOO_FAST_MS = 1000;

export interface WebsiteWindowDeps {
  control: () => WebsiteControl | null;
  /** Takes back the PIN that is shown for a website. */
  closePin: () => void;
  /** Shows the window in front: a question behind the browser would never be answered. */
  bringForward: () => void;
  message: (options: MessageBoxOptions) => Promise<{ response: number }>;
  /** The system's folder picker; null when it was cancelled. */
  chooseFolder: () => Promise<string | null>;
  changed: () => void;
  /** Milliseconds that only go forward (tests pass their own). */
  now?: () => number;
}

const problem = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The question before a marked key runs. A long command says that it goes on. */
export function questionText(question: Omit<PressQuestion, 'signal'>): { message: string; detail: string } {
  const lines = question.detail.split('\n').map(printableName).join('\n');
  const shown = lines.length > MAX_QUESTION_CHARS ? `${lines.slice(0, MAX_QUESTION_CHARS)}\u2026\n\n(It goes on. ${lines.length} characters in all.)` : lines;
  return { message: `Run "${printableName(question.key)}" for ${question.site}?`, detail: `${question.title}\n${shown}` };
}

export class WebsiteWindow {
  constructor(private readonly deps: WebsiteWindowDeps) {}

  /** Puts a typed or offered address on the list once the person has seen exactly which one it is. */
  async add(typed: string): Promise<string | null> {
    const control = this.deps.control();
    if (!control) return 'The agent is not running.';
    let origin: string;
    try {
      origin = websiteAddress(typed);
    } catch (err) {
      return problem(err);
    }
    if (control.view().websites.some((w) => w.origin === origin)) return 'This website is on the list already.';
    const lookalike = origin.includes('xn--') ? '\n\nThis address has letters that can look like other letters. Allow it only if you expected that.' : '';
    const { response } = await this.deps.message({
      type: 'question',
      buttons: ['Allow', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Let ${origin} show your deck?`,
      detail: `It can press the keys on your deck and start work in your project folders. It never sees what a key does, and never a two-factor code.${lookalike}`,
    });
    if (response !== 0) return null;
    try {
      control.add(origin);
      control.showPin(origin);
      return null;
    } catch (err) {
      return problem(err);
    } finally {
      this.deps.changed();
    }
  }

  async remove(origin: string): Promise<void> {
    const { response } = await this.deps.message({
      type: 'warning',
      buttons: ['Take away', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Take ${origin} off the list?`,
      detail: 'Its browsers disconnect now. To show your deck there again, add it and type a new PIN.',
    });
    if (response === 0) await this.change('Could not take the website off the list', (control) => control.remove(origin));
  }

  /** Forgets one browser of a website; the website stays on the list. */
  async removeBrowser(deviceId: string): Promise<void> {
    const site = this.deps.control()?.view().websites.find((w) => w.browsers.some((b) => b.deviceId === deviceId));
    const browser = site?.browsers.find((b) => b.deviceId === deviceId);
    if (!site || !browser) return;
    const { response } = await this.deps.message({
      type: 'warning',
      buttons: ['Take away', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Take ${browser.name} away from ${site.origin}?`,
      detail: 'It disconnects now and needs a new PIN to connect again. The website stays on the list.',
    });
    if (response === 0) await this.change('Could not take the browser away', (control) => control.removeBrowser(deviceId));
  }

  showPin(origin: string | null): void {
    void this.change('Could not change the PIN', (control) => (origin === null ? this.deps.closePin() : void control.showPin(origin)));
  }

  async addFolder(): Promise<void> {
    const folder = await this.deps.chooseFolder();
    if (folder !== null) await this.change('This folder was not added', (control) => control.addFolder(folder));
  }

  removeFolder(number: number): void {
    void this.change('Could not take the folder away', (control) => control.removeFolder(number));
  }

  setEditor(number: number, editorId: string): void {
    void this.change('Could not save the editor', (control) => control.setEditor(number, editorId));
  }

  setAskFirst(keyId: string, asks: boolean): void {
    void this.change('Could not save this', (control) => control.setAskFirst(keyId, asks));
  }

  /** Yes only for the button that says so: closing the question, or nobody answering, is a no. */
  async ask({ signal, ...question }: PressQuestion): Promise<boolean> {
    const now = this.deps.now ?? (() => performance.now());
    const { message, detail } = questionText(question);
    this.deps.bringForward();
    for (let again = ''; ; again = 'That click was too fast to be an answer. Read it, then choose.\n\n') {
      const shownAt = now();
      const { response } = await this.deps.message({ type: 'question', buttons: ['Run it', 'No'], defaultId: 1, cancelId: 1, noLink: true, message, detail: `${again}${detail}`, signal });
      if (response !== 0 || signal.aborted) return false;
      if (now() - shownAt >= TOO_FAST_MS) return true;
    }
  }

  private async change(failed: string, change: (control: WebsiteControl) => void | Promise<void>): Promise<void> {
    const control = this.deps.control();
    if (!control) return;
    try {
      await change(control);
    } catch (err) {
      await this.deps.message({ type: 'error', message: failed, detail: problem(err) });
    }
    this.deps.changed();
  }
}

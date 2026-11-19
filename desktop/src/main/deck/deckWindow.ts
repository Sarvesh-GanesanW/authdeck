import { BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { COMPUTER_DECK_ORIGIN } from '../../../../agent/src/protocol.ts';
import type { DeckAttention, DeckAttentionReason, DeckPlatform } from '../../shared/deckBridge.ts';
import { DECK_IPC, isDeckSender } from '../../shared/deckIpc.ts';
import { computerNameArgument } from './computerNameArgument.ts';
import { deckSession } from './deckSession.ts';
import { DeckError } from './errors.ts';
import { DECK_INDEX_URL } from './scheme.ts';

const ATTENTION_REASONS: readonly DeckAttentionReason[] = ['env-release', 'env-join', 'env-change', 'vault-approve'];
const MAX_TITLE_LENGTH = 120;
const MAX_BODY_LENGTH = 400;

export interface DeckWindowDeps {
  platform: DeckPlatform;
  preload: string;
  exportRoot: string;
  agentPort: () => number;
  computerName: () => string;
  backgroundColor: () => string;
  icon?: string;
  /** Closing hides the window unless the app is quitting. */
  isQuitting: () => boolean;
  /** A window was shown or hidden: the dock follows (macOS). */
  onShownOrHidden: () => void;
  /** Posts a system notification that calls onClick when clicked. */
  notify: (title: string, body: string, onClick: () => void) => void;
}

/** Same-origin navigation only (a reload of the deck); everything else is refused. */
function isDeckUrl(url: string): boolean {
  return url.startsWith(`${COMPUTER_DECK_ORIGIN}/`);
}

/** The attention a page asked for, checked; it goes into a system notification. */
export function readAttention(input: unknown): DeckAttention {
  const { reason, title, body } = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  if (!ATTENTION_REASONS.includes(reason as DeckAttentionReason) || typeof title !== 'string' || typeof body !== 'string') {
    throw new DeckError('bad-name', 'The deck asked for attention without a known reason, title and text.');
  }
  return { reason: reason as DeckAttentionReason, title: title.slice(0, MAX_TITLE_LENGTH), body: body.slice(0, MAX_BODY_LENGTH) };
}

/**
 * The deck window: the app's web build, made once and then kept for as long as the app runs.
 * Closing hides it, and with background throttling off the page keeps answering env requests
 * while hidden. Navigation, new windows and webviews are refused.
 */
export class DeckWindow {
  private window: BrowserWindow | null = null;

  private readonly deps: DeckWindowDeps;

  constructor(deps: DeckWindowDeps) {
    this.deps = deps;
  }

  get webContents(): WebContents | null {
    const window = this.window;
    return window && !window.isDestroyed() ? window.webContents : null;
  }

  /** The window when it exists, to attach a dialog to; never makes one. */
  get browserWindow(): BrowserWindow | null {
    const window = this.window;
    return window && !window.isDestroyed() ? window : null;
  }

  /** Makes the window, hidden, if it isn't there yet, so the deck connects without being shown. */
  ensure(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) return this.window;
    this.window = this.create();
    return this.window;
  }

  show(): void {
    const window = this.ensure();
    if (window.isMinimized()) window.restore();
    if (window.webContents.isLoading()) window.once('ready-to-show', () => this.reveal(window));
    else this.reveal(window);
  }

  isVisible(): boolean {
    const window = this.window;
    return !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
  }

  /** Shows the deck and posts a notification that shows it again when clicked. */
  requestAttention(input: unknown): void {
    const attention = readAttention(input);
    this.show();
    this.deps.notify(attention.title, attention.body, () => this.show());
  }

  /** Returns whether the window is now kept out of screenshots; Linux can't. */
  protectContent(on: unknown): boolean {
    if (typeof on !== 'boolean') throw new DeckError('bad-name', 'Content protection is either on or off.');
    this.ensure().setContentProtection(on);
    return this.deps.platform !== 'linux' && on;
  }

  /** True only for an IPC call from this window's top frame on the deck origin. */
  isFromDeck(event: IpcMainInvokeEvent): boolean {
    const contents = this.webContents;
    if (!contents || event.sender !== contents) return false;
    const frame = event.senderFrame;
    return isDeckSender(frame?.url, !!frame && frame === contents.mainFrame);
  }

  send(channel: string, ...args: unknown[]): void {
    this.webContents?.send(channel, ...args);
  }

  /** The app is quitting: closes for real. */
  destroy(): void {
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = null;
  }

  private reveal(window: BrowserWindow): void {
    if (window.isDestroyed()) return;
    window.show();
    window.focus();
  }

  private create(): BrowserWindow {
    const deps = this.deps;
    const created = new BrowserWindow({
      width: 1024,
      height: 720,
      minWidth: 640,
      minHeight: 480,
      show: false,
      title: 'AuthDeck Deck',
      backgroundColor: deps.backgroundColor(),
      icon: deps.icon,
      webPreferences: {
        preload: deps.preload,
        session: deckSession(deps.exportRoot, deps.agentPort),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        navigateOnDragDrop: false,
        spellcheck: false,
        safeDialogs: true,
        // The deck must answer env requests with its window closed.
        backgroundThrottling: false,
        // Key clicks play a sound without a click on the page first.
        autoplayPolicy: 'no-user-gesture-required',
        additionalArguments: [computerNameArgument(deps.computerName())],
      },
    });
    const contents = created.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => {
      if (!isDeckUrl(event.url)) event.preventDefault();
    });
    contents.on('will-frame-navigate', (event) => {
      if (!isDeckUrl(event.url)) event.preventDefault();
    });
    contents.on('will-redirect', (event) => {
      if (!isDeckUrl(event.url)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
    const visibility = () => {
      this.send(DECK_IPC.windowVisibility, this.isVisible());
      deps.onShownOrHidden();
    };
    created.on('show', visibility);
    created.on('hide', visibility);
    created.on('minimize', visibility);
    created.on('restore', visibility);
    created.on('close', (event) => {
      if (deps.isQuitting()) return;
      event.preventDefault();
      created.hide();
    });
    created.on('closed', () => {
      if (this.window === created) this.window = null;
    });
    void created.loadURL(DECK_INDEX_URL);
    return created;
  }
}

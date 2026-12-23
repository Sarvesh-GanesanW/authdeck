import { BrowserWindow, Menu, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { COMPUTER_DECK_ORIGIN } from '../../../../agent/src/protocol.ts';
import type { DeckPlatform } from '../../shared/deckBridge.ts';
import { DECK_IPC, isDeckSender } from '../../shared/deckIpc.ts';
import type { WindowLook } from '../../shared/windowLook.ts';
import { attentionNotice } from './attention.ts';
import { computerNameArgument } from './computerNameArgument.ts';
import { deckFrame, paintDeckFrame } from './deckFrame.ts';
import { deckSession } from './deckSession.ts';
import { DeckError } from './errors.ts';
import { DECK_INDEX_URL } from './scheme.ts';
import { textMenuItems } from './textMenu.ts';
import { WindowReadiness } from './windowLifecycle.ts';

export interface DeckWindowDeps {
  platform: DeckPlatform;
  preload: string;
  exportRoot: string;
  agentPort: () => number;
  computerName: () => string;
  /** The paper and ink the window opens with; the page then says which ones a person chose. */
  look: () => WindowLook;
  icon?: string;
  /** Closing hides the window unless the app is quitting. */
  isQuitting: () => boolean;
  /** A window was shown or hidden: the dock follows (macOS). */
  onShownOrHidden: () => void;
  /** Posts a system notification that calls onClick when clicked. */
  notify: (title: string, body: string, onClick: () => void) => void;
  /** Called when the deck window is torn down for real (destroy or real close). */
  onClosed?: () => void;
}

/** Same-origin navigation only (a reload of the deck); everything else is refused. */
function isDeckUrl(url: string): boolean {
  return url.startsWith(`${COMPUTER_DECK_ORIGIN}/`);
}

/**
 * The deck window: the app's web build, made once and then kept for as long as the app runs.
 * Closing hides it, and with background throttling off the page keeps answering env requests
 * while hidden. Navigation, new windows and webviews are refused.
 */
export class DeckWindow {
  private window: BrowserWindow | null = null;
  private readonly readiness = new WindowReadiness<BrowserWindow>();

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
    this.readiness.show(window);
  }

  isVisible(): boolean {
    const window = this.window;
    return !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
  }

  /**
   * Brings the deck forward without taking keyboard focus, and posts a notification whose click
   * shows and focuses it.
   */
  requestAttention(input: unknown): void {
    const notice = attentionNotice(input);
    const window = this.ensure();
    this.readiness.requestAttention(window);
    this.deps.notify(notice.title, notice.body, () => this.show());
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

  /** Closes for real: the app is quitting, or the deck stopped being paired. Opening makes a new window. */
  destroy(): void {
    const current = this.window;
    this.window = null;
    this.readiness.detach(null);
    if (current && !current.isDestroyed()) current.destroy();
    this.deps.onClosed?.();
  }

  private create(): BrowserWindow {
    const deps = this.deps;
    const look = deps.look();
    const created = new BrowserWindow({
      width: 1024,
      height: 720,
      minWidth: 360,
      minHeight: 480,
      show: false,
      title: 'AuthDeck',
      backgroundColor: look.paper,
      ...deckFrame(deps.platform, look),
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
    this.readiness.attach(created, (run) => created.once('ready-to-show', run));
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
    contents.on('did-change-theme-color', (_event, paper) => paintDeckFrame(created, deps.platform, paper));
    contents.on('context-menu', (_event, params) => {
      const items = textMenuItems(params, deps.platform === 'macos');
      if (items.length > 0 && !created.isDestroyed()) Menu.buildFromTemplate(items).popup({ window: created });
    });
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
      if (this.window === created) {
        this.window = null;
        this.readiness.detach(created);
        deps.onClosed?.();
      }
    });
    void created.loadURL(DECK_INDEX_URL);
    return created;
  }
}

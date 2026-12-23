import { bringForwardWithoutFocus, type ForwardableWindow } from './attention.ts';

/** A window candidate for a modal dialog parent: alive and visible on screen. */
export interface ModalParentCandidate {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
}

/**
 * Returns `win` only when it is alive, visible, and not minimized; otherwise `undefined`, so
 * macOS never attaches a modal sheet to a hidden window.
 */
export function visibleDialogParent<W extends ModalParentCandidate>(win: W | null | undefined): W | undefined {
  return win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() ? win : undefined;
}

/** The BrowserWindow subset needed to reveal or draw attention to the deck window. */
export interface RevealableWindow extends ForwardableWindow {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

type PendingReveal = 'none' | 'attention' | 'show';

/**
 * Tracks a single window's one-shot 'ready-to-show' readiness and pending reveal intent.
 * Checking `webContents.isLoading()` instead can hang forever after 'ready-to-show' already fired
 * (for example during a reload) or stack duplicate 'ready-to-show' listeners.
 */
export class WindowReadiness<W extends RevealableWindow> {
  private window: W | null = null;
  private ready = false;
  private pending: PendingReveal = 'none';

  /** Starts tracking a freshly created window and attaches its single 'ready-to-show' listener. */
  attach(window: W, onceReadyToShow: (run: () => void) => void): void {
    this.window = window;
    this.ready = false;
    this.pending = 'none';
    onceReadyToShow(() => this.markReady(window));
  }

  /** Clears tracked state when `window` closes or is destroyed. */
  detach(window: W | null): void {
    if (window !== null && this.window !== window) return;
    this.window = null;
    this.ready = false;
    this.pending = 'none';
  }

  /** Shows and focuses `window` immediately if ready, or once 'ready-to-show' fires. */
  show(window: W): void {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    if (!this.isReady(window)) {
      this.pending = 'show';
      return;
    }
    this.reveal(window);
  }

  /** Brings `window` forward without focus immediately if ready, or once 'ready-to-show' fires. */
  requestAttention(window: W): void {
    if (window.isDestroyed()) return;
    if (!this.isReady(window)) {
      if (this.pending === 'none') this.pending = 'attention';
      return;
    }
    bringForwardWithoutFocus(window);
  }

  private isReady(window: W): boolean {
    return this.window === window && this.ready;
  }

  private markReady(window: W): void {
    if (this.window !== window || window.isDestroyed()) return;
    this.ready = true;
    const pending = this.pending;
    this.pending = 'none';
    if (pending === 'show') this.reveal(window);
    else if (pending === 'attention') bringForwardWithoutFocus(window);
  }

  private reveal(window: W): void {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }
}

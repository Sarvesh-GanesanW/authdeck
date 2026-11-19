/**
 * Focus return for the computer deck. A click on the deck window makes AuthDeck Agent the app in
 * front, so a shortcut, typed text or 2FA code sent then would land in the deck. Before such an
 * action from a device paired as `form: 'computer'`, the agent brings back the app that was in
 * front before the deck, waits until it is, then acts. Phones and tablets are never affected.
 *
 * Spiked on macOS 27 with Electron 45.3.3 (docs/computer-deck.md, "Keys act on the app you were
 * in"): `type: 'panel'` and `focusable: false` both still make the app active on a click, so a
 * non-activating window is not available without native code.
 *
 * Per platform (slice C implements FocusReturn; this file is the contract and the pure parts):
 * - macOS: `lsappinfo visibleProcessList` lists apps front to back; the first one that isn't this
 *   process is the target. It comes forward with `open -a <bundle path>`, the same step the
 *   "shortcut in app" keys use (no Automation permission). `lsappinfo setfront` is refused for
 *   other apps (permErr -54), so it is not used.
 * - Windows: the helper walks the z-order down from the deck window (GetWindow GW_HWNDNEXT) to
 *   the first visible, unowned top-level window of another process and calls SetForegroundWindow,
 *   which Windows allows because this process owns the foreground right after the click.
 * - Linux X11: `_NET_CLIENT_LIST_STACKING` (bottom to top) gives the topmost window of another
 *   process (`_NET_WM_PID`); `xdotool windowactivate --sync` brings it forward.
 * - Linux Wayland: no app may move focus, so `supported` is false and the deck says so where it
 *   matters; 2FA keys copy the code instead of typing it.
 */

/** How long to wait for the deck to finish becoming the app in front before handing focus back. */
export const DECK_ACTIVATION_WAIT_MS = 300;
/** How long the app the person was in may take to come back to the front. */
export const FOCUS_RETURN_WAIT_MS = 1000;

export interface FocusReturn {
  /** False where focus can't be moved (Wayland); actions then go to whatever is in front. */
  readonly supported: boolean;
  /**
   * Brings back the app that was in front before the deck. Resolves once it is in front (or at
   * once when the deck isn't in front, so nothing needs returning); rejects with an AgentError
   * ('unsupported' or 'failed') that says to click into the app and press the key again.
   */
  returnFocus(): Promise<void>;
}

/** ASNs from `lsappinfo visibleProcessList`, front to back. */
export function parseVisibleProcessList(output: string): string[] {
  return output.match(/ASN:0x[0-9a-f]+-0x[0-9a-f]+/gi) ?? [];
}

/** The ASN `lsappinfo find pid=<pid>` printed, or null. */
export function parseFoundAsn(output: string): string | null {
  return /ASN:0x[0-9a-f]+-0x[0-9a-f]+/i.exec(output)?.[0] ?? null;
}

/** The app in front before this one: the first visible app that isn't `ownAsn`. */
export function previousFrontApp(frontToBack: readonly string[], ownAsn: string | null): string | null {
  return frontToBack.find((asn) => asn !== ownAsn) ?? null;
}

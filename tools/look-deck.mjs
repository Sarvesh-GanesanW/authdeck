/**
 * AuthDeck Agent's side of the computer deck, made up: what the window's preload script puts into
 * the page (app/src/platform/deckBridge.ts), kept in memory. Runs inside the page before the app
 * (tools/try-look.mjs hands it over as text, so it uses nothing from outside).
 *
 * What it should be like stands in sessionStorage under "look-deck"; without that there is no bridge
 * and the page is a plain browser. The look reads and steers it through window.lookDeck.
 */
export function fakeDeck() {
  const given = sessionStorage.getItem('look-deck');
  if (!given) return;
  const deck = {
    platform: 'windows',
    computerName: 'Workbench',
    protection: 'dpapi',
    touchId: false,
    passcode: null,
    enabled: false,
    unlocked: false,
    blockedUntil: null,
    damaged: false,
    /** What a pairing gets, one after the other: a code of an error, 'wait' for no answer, 'agent' for the real one. */
    tickets: [],
    /** What the person answers in the dialogs of AuthDeck Agent; 'fail' when it can't ask. */
    pairAnswers: [],
    resetAnswers: [],
    protects: true,
    ...JSON.parse(given),
    secrets: new Map(),
    files: new Map(),
    attention: [],
    copied: [],
    protected: [],
    relocked: new Set(),
    visible: new Set(),
  };
  window.lookDeck = deck;

  // The window buttons of the system, as the browser tells a page about them (desktop/src/main/deck/deckFrame.ts).
  if (deck.platform !== 'linux') {
    const buttons = new EventTarget();
    deck.fullScreen = false;
    const taken = deck.platform === 'macos' ? { left: 76, right: 0 } : { left: 0, right: 138 };
    Object.assign(buttons, { getTitlebarAreaRect: () => (deck.fullScreen ? new DOMRect() : new DOMRect(taken.left, 0, innerWidth - taken.left - taken.right, 36)) });
    Object.defineProperty(buttons, 'visible', { get: () => !deck.fullScreen });
    Object.defineProperty(navigator, 'windowControlsOverlay', { value: buttons });
    addEventListener('resize', () => buttons.dispatchEvent(new Event('geometrychange')));
    deck.setFullScreen = (on) => {
      deck.fullScreen = on;
      buttons.dispatchEvent(new Event('geometrychange'));
    };
  }
  let wrong = 0;

  const fail = (code, message = 'Made up for the look.') => {
    throw new Error(`[deck:${code}] ${message}`);
  };
  const LINK_KEY = 'authdeck_link_v1';
  const secret = (name) => {
    if (deck.damaged) fail('storage-damaged');
    if (deck.protection === 'none' && name !== LINK_KEY) fail('no-keyring');
    if (deck.enabled && !deck.unlocked && name !== LINK_KEY) fail('locked');
  };
  const file = () => {
    if (deck.damaged) fail('storage-damaged');
  };
  const answer = (list) => {
    const next = list.shift() ?? false;
    if (next === 'fail') fail('storage-failed');
    return next === 'wait' ? new Promise(() => undefined) : next;
  };
  const check = (passcode) => {
    if (deck.blockedUntil && deck.blockedUntil > Date.now()) return { ok: false, failure: 'blocked', blockedUntil: deck.blockedUntil };
    if (passcode === deck.passcode) {
      wrong = 0;
      return { ok: true };
    }
    if (++wrong < 5) return { ok: false, failure: 'wrong-passcode' };
    deck.blockedUntil = Date.now() + 30_000;
    return { ok: false, failure: 'blocked', blockedUntil: deck.blockedUntil };
  };

  window.authdeckDeck = {
    version: 1,
    platform: deck.platform,
    computerName: deck.computerName,
    agent: {
      address: async () => fail('agent-not-running'),
      pairingTicket: async () => {
        const next = deck.tickets.shift() ?? 'not-armed';
        if (next === 'wait') return new Promise(() => undefined);
        return next === 'agent' ? window.lookTicket() : fail(next);
      },
      askToPairAgain: async () => answer(deck.pairAnswers),
      pairingDone: async () => undefined,
    },
    secrets: {
      protection: async () => deck.protection,
      get: async (name) => (secret(name), deck.secrets.get(name) ?? null),
      set: async (name, value) => (secret(name), void deck.secrets.set(name, value)),
      delete: async (name) => (secret(name), void deck.secrets.delete(name)),
    },
    files: {
      readText: async (path) => (file(), deck.files.get(path) ?? null),
      writeText: async (path, text, options) => (file(), void deck.files.set(path, options?.append ? (deck.files.get(path) ?? '') + text : text)),
      list: async (folder) => {
        file();
        const start = folder === '' ? '' : `${folder}/`;
        return [...deck.files.keys()].filter((p) => p.startsWith(start) && !p.slice(start.length).includes('/')).map((p) => p.slice(start.length));
      },
      remove: async (path) => (file(), void deck.files.delete(path)),
      removeFolder: async (folder) => {
        file();
        for (const path of [...deck.files.keys()]) if (path.startsWith(`${folder}/`)) deck.files.delete(path);
      },
    },
    lock: {
      state: async () => ({ touchId: deck.touchId, passcodeSet: deck.passcode !== null, enabled: deck.enabled, unlocked: deck.unlocked, passcodeBlockedUntil: deck.blockedUntil && deck.blockedUntil > Date.now() ? deck.blockedUntil : null }),
      confirm: async ({ passcode }) => {
        const result = passcode === undefined ? (deck.touchId ? { ok: true } : { ok: false, failure: 'unavailable' }) : check(passcode);
        if (result.ok) deck.unlocked = true;
        return result;
      },
      setPasscode: async ({ current, next }) => {
        const result = deck.passcode === null ? { ok: true } : check(current);
        if (result.ok) deck.passcode = next;
        return result;
      },
      setEnabled: async (enabled) => {
        deck.enabled = enabled;
        if (enabled) deck.unlocked = true;
        return { ok: true };
      },
      relock: async () => void (deck.unlocked = false),
      onRelocked: (listener) => (deck.relocked.add(listener), () => deck.relocked.delete(listener)),
    },
    window: {
      requestAttention: async (what) => void deck.attention.push(what),
      protectContent: async (on) => (deck.protected.push(on), deck.protects),
      isVisible: async () => true,
      onVisibilityChanged: (listener) => (deck.visible.add(listener), () => deck.visible.delete(listener)),
    },
    clipboard: { writeSecret: async (text, ms) => void deck.copied.push({ text, ms }) },
    deck: { askToReset: async () => answer(deck.resetAnswers) },
  };
}

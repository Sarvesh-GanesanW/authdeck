// The recovery phrase on screen when the vault locks, one scenario per process:
// `node --import tsx phraseCover.mts <name>`. The real engine and the real surface store
// (src/auth/ui.ts); each prints `RESULT <json>` for phraseCover.test.ts and the review PoC.
// No phrase word is printed: only whether words were found.
const { actions, bootComputer, engineMod, message, sleep } = await import(new URL('./harness.mts', import.meta.url).href);
const { fileURLToPath, pathToFileURL } = await import('node:url');
const pathMod = await import('node:path');

const APP = pathMod.dirname(pathMod.dirname(pathMod.dirname(fileURLToPath(import.meta.url))));
const { useAuthUi } = await import(pathToFileURL(pathMod.join(APP, 'src/auth/ui.ts')).href);

// The app-state listener the engine registers, so a scenario can send the app to the background.
const reactNative = (await import('react-native')) as any;
const AppState = reactNative.AppState ?? reactNative.default.AppState;
let appStateListener: ((next: string) => void) | null = null;
AppState.addEventListener = (_event: string, listener: (next: string) => void) => {
  appStateListener = listener;
  return { remove() {} };
};
// Time the phone spends in the background: Date.now runs ahead by this much.
const realNow = Date.now;
let skewMs = 0;
Date.now = () => realNow() + skewMs;

const name = process.argv[2];
const pc = bootComputer(name ?? 'x');
const stop = engineMod.startVaultEngine();
await sleep(300);
const out: Record<string, unknown> = {};

/** Every string in the surface state, at any depth: a phrase word must not be among them while locked. */
function surfaceStrings(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') found.push(value);
  else if (Array.isArray(value)) value.forEach((v) => surfaceStrings(v, found));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => surfaceStrings(v, found));
  return found;
}

/** What the screen can reach after the lock: the surface, whether it is covered, and any phrase word in the state. */
function lockedLook(words: string[], flow: string) {
  const state = useAuthUi.getState();
  return {
    surface: state.surface,
    covered: state.phrase !== null && state.phrase.flow === flow && state.phrase.words === null,
    wordsInState: surfaceStrings(state).filter((s) => words.includes(s)).length,
    engineGives: actions.recoveryPhrase(flow) === null ? 'nothing' : 'words',
  };
}

const sameWords = (a: string[] | null | undefined, b: string[]) => Array.isArray(a) && a.length === b.length && a.every((w, i) => w === b[i]);

/** First run: the intro makes the vault and shows its phrase. */
async function setUpShown() {
  useAuthUi.getState().open('intro');
  const made = await actions.createVault('Home');
  useAuthUi.getState().showPhrase(made.flow);
  return { words: made.phrase as string[], flow: made.flow as string };
}

switch (name) {
  case 'lock-covers-phrase': {
    const { words, flow } = await setUpShown();
    out.shownBefore = sameWords(useAuthUi.getState().phrase?.words, words);
    // What the deck's auto-lock and the phone's auto-lock timer call.
    actions.lock();
    await sleep(50);
    out.locked = lockedLook(words, flow);
    await actions.unlock();
    useAuthUi.getState().revealPhrase();
    out.sameWordsAfterUnlock = sameWords(useAuthUi.getState().phrase?.words, words);
    out.surfaceAfterUnlock = useAuthUi.getState().surface;
    break;
  }
  case 'background-lock-mid-setup': {
    const { words, flow } = await setUpShown();
    // The person leaves the app to save the phrase and comes back after more than a minute.
    appStateListener!('background');
    skewMs += 61_000;
    appStateListener!('active');
    await sleep(50);
    out.status = (await import(pathToFileURL(pathMod.join(APP, 'src/auth/engine/store.ts')).href)).useEngineVault.getState().status;
    out.locked = lockedLook(words, flow);
    await actions.unlock();
    useAuthUi.getState().revealPhrase();
    out.sameWordsAfterUnlock = sameWords(useAuthUi.getState().phrase?.words, words);
    out.confirm = await message(actions.confirmRecoverySaved(flow));
    break;
  }
  case 'close-while-covered': {
    const { flow } = await setUpShown();
    actions.lock();
    await sleep(50);
    useAuthUi.getState().close();
    out.surface = useAuthUi.getState().surface;
    out.phrase = useAuthUi.getState().phrase;
    await actions.unlock();
    out.confirm = await message(actions.confirmRecoverySaved(flow));
    break;
  }
  case 'replace-without-phrase-covered': {
    const made0 = await actions.createVault('Home');
    await actions.confirmRecoverySaved(made0.flow);
    useAuthUi.getState().open('vault');
    useAuthUi.getState().open('recovery-setup');
    const made = await actions.replaceVaultWithoutPhrase();
    useAuthUi.getState().showPhrase(made.flow);
    actions.lock();
    await sleep(50);
    out.locked = lockedLook(made.phrase, made.flow);
    await actions.unlock();
    useAuthUi.getState().revealPhrase();
    out.sameWordsAfterUnlock = sameWords(useAuthUi.getState().phrase?.words, made.phrase);
    out.confirm = await message(actions.confirmRecoverySaved(made.flow));
    break;
  }
  default:
    throw new Error(`unknown scenario ${name}`);
}
console.log(`RESULT ${JSON.stringify(out)}`);
stop();
pc.cleanup();
process.exit(0);

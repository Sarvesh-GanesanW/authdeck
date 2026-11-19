# The computer deck

Status: design for 0.5, with the contracts in code. Nothing here ships until the slices below land.

AuthDeck has always needed a phone or tablet: the keys live there, the 2FA codes live there, and
env sets ask a phone before a computer gets any values. The computer deck lets someone with no
phone use all of it from the computer itself. It is a window inside AuthDeck Agent that shows the
same deck the phone shows, and it is one more paired device. People with a phone keep working
exactly as they do now, and a computer deck can sit alongside a phone.

## What you get

- **Keys.** Open the deck from the menu bar (or tray) menu, or from the agent window. It shows your
  pages and keys, and a click on a key does what a tap on the phone does. A shortcut, typed text or
  a typed 2FA code goes to the app and field you were in before you clicked, not to the deck.
- **2FA codes.** The deck can hold your authenticator: add accounts, see codes, and type a code
  into the field you were in. As on a phone, one device holds the codes. That device can be this
  computer.
- **Env sets.** The deck can own a set or be a member of one, and it approves
  `authdeck env run`, `push`, `pull` and join requests. It keeps answering with its window closed:
  a request brings the deck forward and posts a notification.
- **App lock.** Touch ID on Macs that have it. Everywhere else, a passcode you set for the deck.

What it doesn't do: scan QR codes with a camera (add a 2FA account by pasting its `otpauth://`
link or typing its key), pair with other computers (it pairs only with the agent it runs in), or
run without AuthDeck Agent.

## Setting it up

1. Open AuthDeck Agent, then choose **Open Deck** in the menu bar or tray menu (or **Use this
   computer as a deck** in the agent window).
2. The deck pairs with the agent by itself. Nothing to type: the agent opens its pairing window
   and hands the deck the pairing code. The agent's device list then shows
   "<computer name> (computer deck)" with a computer icon. Unpairing it there works as for any
   device.
3. The deck starts with the same four pages a new phone gets.

Pairing is the ordinary pairing, not a shortcut: the deck proves the computer's key with the code
the QR code would carry, and the agent records the deck's own link key, as for a phone. See
"How it's built" below.

## Keys act on the app you were in

A click on the deck makes AuthDeck Agent the app in front. So before a key that presses a shortcut
or types (snippets and 2FA codes alike), the agent brings back the app that was in front before the
deck, waits until it is in front, and then acts. macOS and Windows restore the focused field of an
app that comes back, so the text lands where your cursor was. Keys that open apps, links, files or
run commands don't need this and act at once. Keys pressed on a phone are never affected.

- **macOS:** works. The deck needs AuthDeck Agent turned on under Accessibility, as shortcut and
  typing keys from a phone already do.
- **Windows:** works for apps that don't run as administrator (the same limit as phone keys).
- **Linux X11:** works with `xdotool`, which shortcut and typing keys already need.
- **Linux Wayland:** no app may move focus, so the deck can't return to the app you were in. A
  2FA key copies the code instead and says so ("Copied. Paste it into the field."); a shortcut or
  text key says "On Wayland, keys pressed in the deck can't reach the app you were in. Use them
  from a phone, or switch to an X11 session."

## 2FA codes on the computer

A vault has one device (the 0.3 "solo" rule, which still holds). The deck follows it:

- **No vault yet:** the deck can make one. It shows the recovery phrase once, as a phone does, and
  keeps the phrase out of screenshots and screen sharing on macOS and Windows.
- **Your vault is on a phone:** the deck can take it over with your recovery phrase, exactly as a
  new phone would. That removes the phone from the vault. Before anything is sent, the deck says:

  > Restoring here moves your codes to this computer. Your phone (<phone name>) stops showing them
  > and can't get them back without your recovery phrase. A vault lives on one device at a time.

- **Your vault is on this computer and you get a phone later:** restore on the phone with the
  phrase. That moves the codes to the phone, the same way.

The encrypted backup the agent keeps on this computer works as it does today.

## Env sets on the computer

The deck is an env set member like a phone: it can create a set (and own it), join one of yours
with a six-digit check code, or ask to join a teammate's with key words. Its member line in the set
file has no device kind (`form=-`), so agents and apps from 0.4 read the file unchanged.

`authdeck env run` asks every member device that is connected. The deck stays connected while the
tray app runs, even with its window closed; a request brings the deck window forward and posts a
notification that opens it. "Allow for 15 minutes" works as on a phone and ends when the computer
locks or sleeps.

## The notice

The first time 2FA or env sets are set up in the deck, it shows this once, and Settings keeps it
under "About keys on this computer":

> On this computer, your 2FA keys and env set keys are kept by the computer's own key store
> (Keychain on a Mac, Windows' data protection, or your Linux keyring). Anyone who can sign in as
> you on this computer, or a program running as you, may be able to get at them. On Windows and
> Linux, any program running as you can ask for them without a prompt. A phone keeps them apart
> from the computer; a computer deck can't. Keep this computer locked and free of malware.

On Linux without a keyring (safeStorage reports `basic_text`), the deck refuses to set up 2FA or
env sets: "This computer has no keyring for AuthDeck to keep keys in. Install and unlock GNOME
Keyring or KWallet, then try again." Keys still work there.

## Threat model

What changes when the device that holds keys is the computer it guards:

| Situation | Phone setup (today) | Computer deck |
| --- | --- | --- |
| Laptop stolen while locked (FileVault/BitLocker on) | Codes and env values safe | Same: the key store needs your login |
| Laptop stolen while unlocked, or login password known | Codes and set values safe; only open grants and pulled `.env` files leak | **Everything the deck holds can be read**: 2FA secrets, env set keys, so every value of every set the deck is in |
| Malware running as you, macOS | Can send requests; you deny on the phone | Keychain item is bound to AuthDeck Agent's signature, so other programs get a Keychain prompt; but malware with Accessibility can click Approve in the deck, and can read deck memory if it can attach to it |
| Malware running as you, Windows or Linux | Same as above | **Can decrypt the deck's keys directly** (DPAPI and the Secret Service serve any program of the same user) |
| `authdeck env run` approval | A second device you hold | A click on the same computer: it stops a stolen repo or another computer, not malware here |
| Vault backup on the computer | Encrypted to keys the computer doesn't have | Encrypted to keys the same computer has |

Other limits:

- App lock is enforced by the main process, not only by the deck's screens: with app lock on, the
  main process refuses every secret but the deck's link key until an unlock passes, and forgets
  the unlock when the computer locks or sleeps. It still protects only against someone at the
  keyboard, not against a program running as you.
- The passcode is checked in the main process with scrypt (N=2^17, r=8, p=1, 16-byte salt); after
  5 wrong tries it pauses 30 seconds, doubling up to an hour, and the pause survives restarts.
- macOS: releases signed ad hoc change their signature on each update, and the Keychain then asks
  once whether AuthDeck Agent may use "AuthDeck Agent Safe Storage". Builds signed with a stable
  certificate don't ask.
- The deck's pages, settings and keys (not secrets) sit in the deck's own browser storage inside
  AuthDeck Agent's profile folder, as the browser build keeps them.

## How it's built

```
AuthDeck Agent (Electron main process)
├── the agent (in process, port 47474)  ◀── Noise link over ws://127.0.0.1 ──┐
├── agent window (status, pairing, settings)                               │
└── deck window: the app's web build, served from authdeck-deck://app ─────┘
      preload: window.authdeckDeck (deckBridge.ts) ──IPC──▶ main: secrets, files, lock,
                                                            pairing ticket, attention
```

- **The window.** A normal BrowserWindow with `contextIsolation`, `sandbox`, no `nodeIntegration`,
  `backgroundThrottling: false` (the deck must answer env requests while hidden), audio allowed
  for key clicks, a session partition of its own (`persist:computer-deck`), navigation and new
  windows denied, permission requests denied except `clipboard-sanitized-write`. Closing it
  hides it; quitting the tray app quits it.
- **The page.** `npx expo export --platform web` output, copied into the app bundle at build time
  and served by `protocol.handle('authdeck-deck', ...)` from that folder only, with the scheme
  registered as standard and secure. Every response carries:

  ```
  default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self';
  img-src 'self' data: blob:; media-src 'self' blob: data:;
  connect-src 'self' ws://127.0.0.1:<port> http://127.0.0.1:<port>;
  base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'
  ```

  `'unsafe-inline'` is for styles only (react-native-web writes style tags). No `eval`, no remote
  content.
- **Reaching the agent.** The deck connects like any device, over the encrypted link, to
  `127.0.0.1` and the port the bridge reports. Its page sends `Origin: authdeck-deck://app`, which
  the agent now accepts as it accepts a `localhost` page (`isAllowedPageOrigin`, server.ts). No
  browser page can send that origin, and a native program could send any Origin or none, so this
  opens nothing new.
- **Pairing.** The main process opens the agent's pairing window and hands the deck the pairing
  ticket over IPC: the pair URL the QR code would carry and the PIN. The deck pairs by the URL
  (the computer's key is proven by it, and the one-time secret is 32 bytes), and falls back to the
  PIN only if that fails for a reason other than a refusal. Both are the normal flows. The URL is
  first because PIN pairing pauses for up to an hour after wrong guesses from anyone on the
  network, which would stall the deck's own pairing. The main process closes pairing as soon as
  the deck is done, and refuses a ticket while the agent window's pairing view is open for another
  device. The deck pairs with `form: 'computer'`, a new DeviceForm value older agents ignore.
- **Secrets.** One file, `<AUTHDECK_HOME>/deck/secrets.bin`, sealed with
  `safeStorage.encryptStringAsync` (the sync calls are deprecated in Electron 45), written
  atomically. Names follow expo-secure-store's rule, so the app's existing names work unchanged.
- **Files.** `<AUTHDECK_HOME>/deck/files/`, folder 0700 and files 0600, atomic writes with fsync.
  The vault's local copy and env set copies live here; neither holds anything readable without
  the keys.
- **Lock.** `systemPreferences.canPromptTouchID()` and `promptTouchID(reason)` on Macs; the
  passcode otherwise. Windows Hello is not offered yet.
- **The app.** `src/platform/adapters.ts` defines what the engine needs from a device;
  `appRuntime()` picks native, computer deck or browser. The plain browser build keeps its sample
  vault and env sets.

## Spike results (2026-11-19, macOS 27.2, Electron 45.3.3, Expo SDK 58)

Run from source with `AUTHDECK_HOME` in the session scratchpad and a test agent on port 47610;
nothing touched port 47474, `~/.authdeck` or the installed app.

1. **Web build in an Electron window.** `npx expo export --platform web --output-dir <dir>`
   exported 1265 modules: a 3.1 MB bundle, a 45 KB split chunk, 6 fonts and 7 sounds (3.6 MB in
   all). Served from `authdeck-deck://app` under the CSP above, the deck rendered with both
   fonts, the pixel icons and the app icons the agent sends; no CSP violation was reported (a
   `securitypolicyviolation` listener stayed silent), so the bundle needs no `eval`. A sound file
   fetched with 200 `audio/wav`; playback itself wasn't checked (audio muted).
2. **Origin.** Unchanged, the agent refused the deck's WebSocket ("Could not reach 127.0.0.1"),
   because it allowed only `localhost` origins. With `isAllowedPageOrigin` the same build paired.
3. **Pairing through IPC.** The main process opened pairing and handed the ticket over
   `ipcMain.handle`; the web build's own `pairByPin` (route `pin`) and, in a second run,
   `pairByLink` (route `qr`) paired, `savePairing` saved the computer, and the deck connected
   (`connectedDeviceIds().size === 1`), loading pages and app icons.
4. **safeStorage.** Under the app name "AuthDeck Deck Spike", `isAsyncEncryptionAvailable()`
   was true; `encryptStringAsync` sealed 35 bytes (`v10` prefix) and `decryptStringAsync` read
   them back, including data sealed by the deprecated sync call (`shouldReEncrypt: false`). It
   created one Keychain item, "AuthDeck Deck Spike Safe Storage", with no prompt.
5. **Touch ID.** `systemPreferences.canPromptTouchID()` returned true. No prompt was shown.
6. **Focus.** Partly run, then stopped because it put windows on a screen in use. What it showed
   before that: with `type: 'panel'`, with `focusable: false`, and with both, a real click on the
   deck window still made the Electron app the front app (`lsappinfo front`), so keystrokes sent
   then would land in the deck. `lsappinfo visibleProcessList` lists apps front to back, and
   `lsappinfo setfront` for another app is refused (permErr -54). The focus-return path with
   `open -a` was not run; see the steps below.

### Focus approach: return focus, not a non-activating window

Chosen: the agent returns focus to the app that was in front before the deck (agent/src/focusReturn.ts).

- A non-activating window isn't available: Electron 45's `type: 'panel'` and `focusable: false`
  still activate the app on a click on macOS (spike 6). Getting a real non-activating NSPanel
  needs a native module, which means native code to build, sign and keep up for each Electron.
  On Windows `focusable: false` does give WS_EX_NOACTIVATE, but the deck also has text fields
  (the key editor, the passcode, the recovery phrase), so it would switch focusability back and
  forth, and Linux window managers treat the input hint differently.
- Returning focus uses what the agent already does: "shortcut in app" keys bring an app forward
  with `open -a` on macOS, the PowerShell helper on Windows and `xdotool windowactivate` on X11.
  The deck stays a normal window, so its text fields just work.
- The cost is a short delay before a shortcut or text (the app coming forward, then the existing
  settle wait) and a visible switch back. Wayland can't do it at all, nor could a panel there.

### Focus check, to run later (only with the user's go-ahead, on a screen not in use)

Run from source with a scratch `AUTHDECK_HOME` and a test port, never the installed app.

1. Build the deck (slices A to C merged) and start it: `AUTHDECK_HOME=<scratch>/home npm start`
   in `desktop/` with `"port": 47612` in `<scratch>/home/agent.json`.
2. Open the deck. Add a key "Type text" with the text `deck-focus-check`, and a 2FA key for a test
   account (key `JBSWY3DPEHPK3PXP`).
3. Open TextEdit with a new document and click into it. Click the deck's text key. Expect
   `deck-focus-check` in TextEdit at the cursor, and TextEdit in front afterwards.
4. In Safari, open a page with a text field (for example `data:text/html,<input autofocus>`),
   click into the field, then click the deck's 2FA key. Expect six digits in the field.
5. Click into the deck's key editor and type: the text must go into the deck (its own fields
   still work).
6. With TextEdit in front, press a key on a paired phone: the text lands in TextEdit, with no app
   switch (phones are unaffected).
7. Windows (later, on a test machine): steps 3 to 6 with Notepad and Edge. Linux X11: gedit and
   Firefox. Wayland: expect the copy-instead message.

## Build plan

The slices own disjoint files and build against the contracts below, so A1, B and C can run in
parallel; A2 and D follow (A2 can start in parallel against the contract, then rebase on A1).

| Slice | What | Files it owns |
| --- | --- | --- |
| A1: app platform | `src/platform/native.ts` (expo-secure-store, expo-file-system, expo-local-authentication, exactly as today), `src/platform/computerDeck.ts` (the bridge), `src/platform/device.ts` (`export const device: DevicePlatform`, picked by `appRuntime(Platform.OS, globalThis)`); move the engine to them | `app/src/platform/{native,computerDeck,device}.ts`, `app/src/auth/engine/{secrets,localFiles,lostOwnLine,localCopy}.ts`, `app/src/auth/env/storage.ts`, `app/src/net/linkIdentity.ts`, `app/src/auth/useVault.ts` (`isMockVault` = runtime is browser), `app/src/screens/env/source.ts`, `app/src/screens/pair/pairing.ts` (name and form from `device.identity`), `app/src/auth/env/engine.ts` (env member form `computer` written as null), tests under `app/test/platform/` |
| A2: deck screens | Automatic pairing view, passcode sheet, the notice, the solo-move warning, Wayland copy fallback, content protection, desktop wording | `app/src/screens/pair/{PairScreen,DeckPairing}.tsx` (new DeckPairing), `app/src/screens/settings/{SettingsSheet,AuthenticatorSection,ComputerSheet}.tsx`, `app/src/screens/settings/DeckPasscodeSheet.tsx` (new), `app/src/screens/authflows/{RestoreFlow,VaultIntro,RecoverySetup}.tsx`, `app/src/screens/env/{EnvRequestSheet,EnvSetsSection}.tsx`, `app/src/screens/deck/typeOtp.ts`, `app/src/ui/SecureSheet.tsx`, `app/src/App.tsx`, `app/src/auth/engine/lockWords.ts` |
| B: desktop | Deck window, scheme and CSP, preload, secrets/files/lock/pairing/attention handlers, downloads (deck backup) with a save dialog, tray and window entries, computer icon, export and packaging | `desktop/src/main/deck/*` (new), `desktop/src/preload/deckPreload.ts` (new), `desktop/src/main/{main,tray,agentHost}.ts`, `desktop/src/renderer/{renderer,icons}.ts`, `desktop/scripts/build.mjs` (runs the expo export into `out/deck`), `desktop/package.json` (`files`), `desktop/test/deck*.test.ts` |
| C: agent | FocusReturn for macOS, Windows (helper command) and X11; call it before hotkey and text plans for devices paired as `computer`; Wayland copy signal | `agent/src/focusReturn.ts`, `agent/src/actions/runner.ts`, `agent/src/platform/winHelperSource.ts`, `agent/test/focusReturn*.test.ts` |
| D: docs and site | README, docs/agent.md (origin rule, computer form), docs/authenticator.md (the deck as the vault device), docs/env.md (threat model rows above), website copy | `README.md`, `docs/*.md`, `site/src/**` |

Slice 0 (this commit set) already made: the `computer` DeviceForm and the deck origin in
`protocol.ts` (both copies), the handshake accepting `computer`, `isAllowedPageOrigin` in
`agent/src/server.ts`, the bridge contract (`deckBridge.ts`, two copies, checked by
`scripts/check-protocol.mjs`), the IPC channels (`desktop/src/shared/deckIpc.ts`, with a
compile-time check that every request has a channel), the app adapter interfaces
(`app/src/platform/adapters.ts`), the FocusReturn contract and its macOS parsers, and tests.

Shared rules for every slice: load the repo's conventions, no secret in logs or argv, tests never
touch `~/.authdeck` or port 47474, and a slice that changes `deckBridge.ts` copies it to both
places and keeps `node scripts/check-protocol.mjs` green.

## Wiring table

Every element the deck adds or changes, and what answers it.

| Element | Where | Handler | Route |
| --- | --- | --- | --- |
| Open Deck (tray menu) | desktop tray | `showDeck()` (B) | creates or shows the deck window |
| Use this computer as a deck (agent window) | desktop renderer | IPC `authdeck:open-deck` (B) | `showDeck()` |
| Deck device row with computer icon | desktop renderer | `DeviceView.form === 'computer'` (B) | agent config `devices[].form` |
| Pairing with this computer… view | DeckPairing (A2) | `device.platform` → bridge `agent.pairingTicket()` then `pairByLink`, fallback `pairByPin`, then `agent.pairingDone()` | `deck:agent.pairingTicket` → `RunningAgent.openPairing()`; link handshake to `127.0.0.1:<port>` |
| Pairing failed, Try again | DeckPairing (A2) | same as above | same |
| Deck keys (all kinds) | DeckScreen (unchanged) | `run` request over the link | agent `run`; FocusReturn first for hotkey and text from `form: 'computer'` (C) |
| 2FA key | typeOtp.ts (A2) | vault unlock, then `run` text with `secret: true`; on Wayland `Clipboard.setStringAsync` and the copy message | agent `run` with FocusReturn (C) |
| Unlock (Touch ID) | vault and env sheets | `device.owner.confirmOwner(reason)` (A1) | `deck:lock.confirm` → `systemPreferences.promptTouchID` (B) |
| Unlock (passcode) | DeckPasscodeSheet (A2) | `device.owner.confirmOwner(reason, passcode)` (A1) | `deck:lock.confirm` → scrypt check, backoff (B) |
| App lock switch | AuthenticatorSection (A2) | `appLockChange` rules (unchanged) + `deck:lock.setEnabled` | B |
| Set or change passcode | DeckPasscodeSheet (A2) | `deck:lock.setPasscode` | B |
| Lock now / auto-lock | existing vault lock | `deck:lock.relock` | B; B also relocks on `lock-screen` and `suspend` and sends `deck:event.relocked` |
| Make a vault | VaultIntro (A2), engine (A1) | `engineActions` (unchanged) on `device.secrets` and `device.files` | `deck:secrets.*`, `deck:files.*`; agent vault methods as today |
| Restore with phrase (moves the vault) | RestoreFlow (A2) | the move warning, then the existing restore | same |
| Recovery phrase screen | RecoverySetup (A2) | `deck:window.protectContent(true/false)` around it | `BrowserWindow.setContentProtection` |
| Add account: paste link or type key | QrScanner PasteLink, ManualStep (unchanged) | existing add flow | — |
| Keys-on-this-computer notice | Settings and first 2FA or env setup (A2) | shown once; "seen" kept in AsyncStorage | — |
| No keyring refusal (Linux) | vault and env setup (A2) | `device.secrets.protection() === 'none'` | `deck:secrets.protection` → `safeStorage.getSelectedStorageBackend()` |
| Env request (run, push, pull, join) | EnvRequestSheet (A2) | existing env engine; on arrival `device.attention.request(...)` | `deck:window.requestAttention` → show and focus the window, `Notification` that shows it on click (B) |
| Approve / Deny / Allow for 15 minutes | EnvRequestSheet (unchanged) | existing env methods | agent env as today |
| Deck backup: Export | SettingsSheet (unchanged web path) | blob download | B: deck session `will-download` → save dialog |
| Deck backup: Import | SettingsSheet (unchanged web path) | file input | Electron's open dialog |
| Computers sheet | ComputerSheet (A2) | hides network pairing and `KEY_IN_BROWSER_NOTICE` in the deck | — |

## Not verified yet

- Windows and Linux: nothing in this design has run there. The focus return helper, DPAPI and the
  Linux keyrings, content protection (Linux has none), notifications and the deck window all need
  a test machine.
- The focus check above, on macOS.
- Touch ID prompting (only availability was checked), and how a Touch ID sheet over the deck
  interacts with focus return.
- `authdeck env run` against the deck end to end: the test agent's env socket didn't start in the
  spike because the scratch path made the socket path longer than macOS allows (104 bytes), an
  existing limit of long `AUTHDECK_HOME` paths.
- Sound playback in the deck (files load; audio was muted).

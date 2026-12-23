# The computer deck

AuthDeck used to need a phone or tablet: the keys live there, the 2FA codes live there, and env
sets ask a phone before a computer gets any values. The computer deck lets you use all of it with
no phone. It is a window inside AuthDeck Agent that shows the same deck a phone shows, and it is
one more paired device. If you have a phone, nothing changes for it, and a computer deck can sit
alongside it.

A phone is still the safer place for 2FA codes and env set keys. Read "Threat model" below before
you move them to the computer.

## What you get

- **Keys.** Your pages and keys, in a window. A click on a key does what a tap on the phone does. A
  shortcut, typed text or a typed 2FA code goes to the app you were in before you clicked, not to
  the deck.
- **2FA codes.** The deck can hold your authenticator: add accounts, see codes, and type a code
  into the field you were in. One device holds the codes, as on a phone, and that device can be
  this computer.
- **Env sets.** The deck can own a set or be a member of one. It answers `authdeck env run`,
  `push`, `pull` and join requests, even with its window closed.
- **App lock.** Touch ID on Macs that have it. Everywhere else, a passcode you set for the deck.

What it doesn't do:

- Scan QR codes. Add a 2FA account by pasting its `otpauth://` link or typing its key.
- Pair with other computers. It pairs only with the agent it runs in.
- Run without AuthDeck Agent. Quitting the agent quits the deck.

## Setting it up

1. Open AuthDeck Agent.
2. Choose **Open Deck** in the menu bar menu (**Open deck** in the tray menu on Windows and
   Linux), or **Open a deck here** in the agent window. Once the deck is paired, that
   button reads **Open deck**.
3. The deck pairs with the agent. There's nothing to type: opening the deck is what asks AuthDeck
   Agent to pair it. The agent's device list then shows the deck with a computer icon. Unpairing
   it there works as for any device (see below).
4. The deck starts with the same four pages a new phone gets.

Closing the deck window hides it; the deck keeps running while AuthDeck Agent does. The window takes
the colours you choose in the deck's settings, its frame too; on Linux the frame is your desktop's.

The deck pairs only when you asked for it. If the deck asks to pair at any other time, AuthDeck
Agent hands it nothing, and the deck says: "AuthDeck Agent didn't hand the deck a pairing code.
Pair it here, or use "Open a deck here" in the AuthDeck Agent window." with a **Pair** button.
Pair shows a system dialog from AuthDeck Agent, "Pair this deck with AuthDeck Agent?" ("The deck
on this computer connects to AuthDeck Agent here. Nothing leaves this computer.", with **Pair**
and **Cancel**, Cancel the default), and the deck pairs only if you choose Pair there. On Cancel
the deck stays as it was. Any other failure offers **Try again**, which asks in the same dialog
first: the deck can't tell whether a pairing it may use is still waiting, so it never tries
without your go-ahead. (The menu item is "Open Deck" on macOS and "Open deck" elsewhere.)

### Unpairing and pairing again

When the deck stops being paired, however that happens (**Unpair** on its row in the agent window,
removing it from a phone's device list, or **Reset deck** from its row or from the deck), the deck
window closes and the agent window comes forward on its device list. From there you choose:
**Open a deck here** pairs the deck again, or **Pair another device** pairs a phone or tablet. The
pairing view doesn't open by itself because the deck left; it shows only when no device is paired
at all, as it always does.

Once you unpair the deck in the agent window, it stays unpaired. It never pairs again by itself,
also after AuthDeck Agent restarts: the agent keeps a note that this computer unpaired the deck
(`<AUTHDECK_HOME>/deck/unpaired`). Open Deck in the menu then shows the agent window instead of a
deck that couldn't pair. Should a deck page still find itself unpaired (say, it was open when
the agent restarted), it says "This computer unpaired the deck." with a **Pair again** button,
which asks in the same system dialog, "Pair this deck with AuthDeck Agent?"; the deck pairs only
if you confirm there. Cancel is the dialog's default, and a Cancel leaves nothing armed. Asking
again while that dialog is open doesn't open a second one.

**Open a deck here** in the agent window is you asking outright, so it lets the deck pair even
after an unpairing, as a confirmed Pair or Pair again does. Each of them clears the note.

Each time the deck pairs, it makes a new link key (the key the agent knows it by). So a copy of the
old key, taken before you unpaired the deck, is useless afterwards.

## Keys act on the app you were in

A click on the deck makes AuthDeck Agent the app in front. So before a key presses a shortcut or
types (text snippets and 2FA codes alike), the agent brings back the app that was in front before
the deck, waits until it is in front, and then acts. Apps put the cursor back in the field they
had focused, so the text lands where your cursor was.

You'll see the switch happen, and keys from the deck take a moment longer than keys from a phone:
the agent waits up to a second for the app to come back, then a short pause (0.15 seconds) for
its cursor. If the app doesn't come back in time, nothing is typed, and the key says "The app you
were in didn't come back to the front, so AuthDeck didn't send the keys." Click into the app and
press the key again.

What doesn't switch back:

- Keys that open an app, a link, a file or a folder, or run a command, act at once.
- A "shortcut in app" key brings its own app forward, as it always has.
- In a multi-step key, once a step has opened something (an app, a link, a file, a terminal
  command), the keys after it go to what that step opened.
- Keys pressed on a phone or tablet. They are never affected.

Per system:

- **macOS:** works. The deck needs AuthDeck Agent turned on under Accessibility, as shortcut and
  typing keys from a phone already do.
- **Windows:** works for apps that don't run as administrator, the same limit as keys from a phone.
- **Linux X11:** works with `xdotool`, which shortcut and typing keys already need.
- **Linux Wayland:** no app may move focus there, so the deck can't return to the app you were in.
  A 2FA key copies the code instead and says "Copied. Paste it into the field."; AuthDeck clears
  the code from the clipboard after 30 seconds if it's still there. The same happens on X11
  without `xdotool`. Clipboard history and sync tools (Klipper, GSConnect, KDE Connect and the
  like) may keep their own copy of the code, which that 30-second clear can't remove. A code is
  good for 30 seconds, but turn off those tools' history for AuthDeck if you can. A shortcut or text key says "On Wayland, keys pressed in the deck can't reach
  the app you were in. Use them from a phone, or switch to an X11 session."

## 2FA codes on the computer

A vault lives on one device at a time (the "solo" rule from 0.3, which still holds). The deck
follows it:

- **No vault yet:** the deck can make one. It shows the recovery phrase once, as a phone does.
  While the phrase is on screen, the deck window is hidden from screenshots and screen sharing on
  macOS and Windows. On macOS that may not stop every capture tool. On Linux the deck can't block
  screenshots at all, so it doesn't say "Screenshots are blocked on this screen." there. If the
  vault locks while the phrase is on screen (see "App lock"), the words are covered until you
  unlock, then the same phrase comes back at the same step. Typed phrase words, a setup key being
  entered and a shown env value close instead.
- **Your vault is on a phone:** the deck can take it over with your recovery phrase, as a new
  phone would. That removes the phone from the vault. Before anything is sent, the deck says so:

  > **Move your codes to this computer?** Restoring here moves your codes to this computer. The
  > phone or tablet they are on now stops showing them, and can't get them back without your
  > recovery phrase. A vault lives on one device at a time.

  The deck can't name the phone: until the phrase opens the vault, the device names in it are
  encrypted. **Move them here** goes on to the phrase; **Cancel** leaves everything as it is.
- **Your vault is on this computer and you get a phone later:** restore on the phone with the
  phrase. That moves the codes to the phone in the same way.

The encrypted vault folder the agent keeps on this computer works as it does with a phone.

## Env sets on the computer

The deck is an env set member like a phone. It can create a set (and own it), join one of yours
with a six-digit check code, or ask to join a teammate's with key words.

`authdeck env run` asks every member device that is connected. The deck stays connected while
AuthDeck Agent runs, even with its window closed. A request brings the deck window forward without
taking keyboard focus from the app you are typing in, and posts a notification that opens it. The notification names the set and the computer, never the
command. Allow, Deny and "Allow for 15 minutes" work as on a phone. A 15-minute grant ends when
the computer locks or sleeps, as it does today.

A request can pop up under a click or a key press you meant for something else, so it can't be
approved by accident, in the deck or on a phone. For the first second after a request shows its
answers, every answer but Deny is dimmed and can't be pressed; then they simply become active.
Focus starts on the request itself, not a button, so Enter or Space presses nothing. Tab reaches
Deny first, then Allow once, then Allow for 15 minutes (or Deny, then the one approval), though
the buttons sit where they always have. A join request from one of your own devices, for the
vault or for a set, works the same way: Answer and Approve wait a second each time they appear,
and focus starts on the request.

In the set file, the deck's member line has no device kind (`form=-`), so agents and apps from 0.4
read the file unchanged.

## App lock

- **Touch ID** on a Mac that has it.
- **A passcode** everywhere else (6 to 128 characters). Only a salted hash of it is kept, sealed
  like the deck's other secrets. After 5 wrong tries the deck pauses for 30 seconds, then twice as
  long after each further wrong try, up to an hour. The pause is kept with the passcode, so
  quitting AuthDeck Agent doesn't end it. That holds against someone at the deck, not against
  someone with full use of your account (see below).
- Windows Hello is not offered yet.

With app lock on, AuthDeck Agent itself refuses to hand the deck any secret except its link key
until you unlock, so a locked deck can't show or type a code. The unlock ends when the computer
sleeps, and on macOS and Windows when the screen locks. A lock that comes while an unlock is
still waiting its turn (a passcode behind another check, or app lock being turned on) wins: that
unlock doesn't count. On Linux, Electron doesn't report a
locked screen, so only sleep ends it there.

The deck locks after 5 minutes without use (no click, key or scroll in the deck), after 1 minute
while its window is hidden or minimized, and at once when the computer locks or sleeps. Locking
the vault also ends the unlock in AuthDeck Agent, so env set keys are withheld again too. The
vault's "Lock after" choice from a phone isn't offered in the deck; Settings shows this rule
instead.

With no Touch ID and no passcode yet, an unlock or the App lock switch opens the sheet that sets a
deck passcode first. The deck never asks you to set a screen lock in the system settings.

What app lock covers: it stops someone from using the deck window, for example at your desk while
you are away. It is not a barrier against someone with full use of your unlocked account. They can
reach the stored keys directly, without the deck, and restoring an older copy of the deck's
secrets file brings back its older passcode state (an older passcode, app lock off, or no pause).
So lock your computer when you step away.

## The notice

The first time you set up 2FA or env sets in the deck, it shows this once. Settings keeps it under
"About keys on this computer":

> **Keys and secrets are on this computer**
>
> Your 2FA keys and env set keys are kept by this Mac's Keychain. Anyone who can sign in as you on
> this computer can get at them. Another program gets a Keychain prompt before it can read them,
> but one allowed to control your Mac can still reach them.
>
> A phone keeps them apart from the computer they protect; a computer deck can't. If you have a
> phone, it is the safer place for them.
>
> Keep this computer locked when you step away, and free of malware.

On Windows the store is "Windows' data protection" and on Linux "your keyring (GNOME Keyring or
KWallet)", and the second sentence reads "Any program running as you can read them without a
prompt." The first time, the buttons are **Cancel** and **I understand**; Cancel stops the
setup.

On Linux without a keyring, the deck refuses to set up 2FA or env sets: "This computer has no
keyring for AuthDeck to keep keys in. Install and unlock GNOME Keyring or KWallet, then try again."
That sentence shows above the setup buttons (Set up a new vault, Restore with recovery phrase, and
Create set or Make keys on an env request), which stay off. Keys still work there. The deck counts GNOME Keyring (or another Secret Service keyring) and
KWallet as a keyring; Electron's built-in fallback (`basic_text`) and an unknown store don't count.

## Threat model

With a phone, the keys sit on a second device. With the computer deck, they sit on the computer
they guard. This is what changes:

| Situation | Phone | Computer deck |
| --- | --- | --- |
| Laptop stolen while locked, disk encrypted (FileVault or BitLocker) | Codes and env values safe | Same: the key store needs your login |
| Laptop stolen while unlocked, or login password known | Codes and set values safe; only open grants and pulled `.env` files leak | **Everything the deck holds can be read**: 2FA secrets and env set keys, so every value of every set the deck is in |
| Malware running as you, macOS | Can send requests; you deny on the phone | The keychain item belongs to AuthDeck Agent, so another program gets a Keychain prompt. But malware with Accessibility can click Allow in the deck, and malware that can attach to AuthDeck Agent can read the deck's memory |
| Malware running as you, Windows or Linux | Same as above | **Can decrypt the deck's keys directly**: Windows' data protection and Linux keyrings answer any program running as the same user |
| `authdeck env run` approval | A second device you hold | A click on the same computer. It stops a stolen repo or another computer, not malware on this one |
| The vault folder on the computer | Encrypted to keys the computer doesn't have | Encrypted to keys the same computer has |
| The device's link key leaks | Works from anywhere on the network until you unpair the phone | Works only from this computer: the agent refuses the deck's key from any other address. Unpairing the deck and pairing it again makes a new key |

Other limits:

- App lock protects against someone at the keyboard, not against a program running as you, or
  someone with full use of your unlocked account (see "App lock").
- On Linux the deck can't keep its window out of screenshots or screen sharing. On macOS, content
  protection may not stop every capture tool.
- On Linux, a copied 2FA code can land in clipboard history or sync tools (Klipper, GSConnect,
  KDE Connect), and the 30-second clear can't remove those copies.
- macOS builds signed ad hoc get a new signature with each update, and the Keychain then asks once
  whether AuthDeck Agent may use "AuthDeck Agent Safe Storage". Builds signed with a stable
  certificate don't ask.
- The deck's pages, settings and keys (the deck keys, not secrets) are in the deck's own browser
  storage inside AuthDeck Agent's profile folder, as in the browser build of the app.

## How it's built

```
AuthDeck Agent (Electron main process)
├── the agent (in process, port 47474)  ◀── encrypted link over ws://127.0.0.1 ──┐
├── agent window (status, pairing, settings)                                   │
└── deck window: the app's web build, served from authdeck-deck://app ─────────┘
      preload: window.authdeckDeck (deckBridge.ts) ──IPC──▶ main: secrets, files, lock,
                                                            pairing ticket, attention
```

- **The window.** A normal BrowserWindow with `contextIsolation`, `sandbox`, no `nodeIntegration`,
  `backgroundThrottling: false` (the deck must answer env requests while hidden), audio allowed
  for key clicks, a session of its own (`persist:computer-deck`), navigation and new windows
  denied, and every permission request denied except `clipboard-sanitized-write`. Closing it hides
  it; quitting AuthDeck Agent quits it. Every IPC handler answers only the deck page.
- **Its frame.** On Windows and macOS the window has no title bar of its own: the page draws a row of
  36 px (`app/src/ui/WindowBar.web.tsx`) and the system lays its buttons over it
  (`desktop/src/main/deck/deckFrame.ts`). The page names its paper in `<meta name="theme-color">`, and
  the main process paints the window and the ground of the buttons in it. It takes only the papers of
  the app's own colour sets.
- **The page.** `npx expo export --platform web` output, copied into the app at build time
  (`desktop/scripts/build.mjs`, into `out/deck`) and served by `protocol.handle('authdeck-deck', ...)`
  from that folder only, with the scheme registered as standard and secure. Every response
  carries:

  ```
  default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self';
  img-src 'self' data: blob:; media-src 'self' blob: data:;
  connect-src 'self' ws://127.0.0.1:<port> http://127.0.0.1:<port>;
  base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'
  ```

  `'unsafe-inline'` is for styles only (react-native-web writes style tags). No `eval`, no remote
  content.
- **Reaching the agent.** The deck connects like any device, over the encrypted link, to
  `127.0.0.1` and the port the bridge reports. The agent refuses a device saved as `computer`, or
  a pairing that claims that form, from any address but loopback, so the deck can't sign in or
  pair from another computer on the network. Its page sends `Origin: authdeck-deck://app`, which
  the agent accepts as it accepts a `localhost` page. See [the agent's security
  notes](agent.md#the-computer-deck).
- **Pairing.** The main process opens the agent's pairing and hands the deck the pairing ticket
  over IPC: the pair URL the QR code would carry, and the PIN. It hands one over only when a
  person asked to pair (Open Deck while the deck isn't paired and this computer didn't unpair it,
  Open a deck here, or a confirmed "Pair this deck with AuthDeck Agent?" dialog);
  otherwise it refuses with `not-armed`. Cancel in that dialog ends any arming left from before. Before it pairs, the deck makes a new link key. The deck pairs by the URL (which
  proves the computer's key and carries a 32-byte one-time secret) and falls back to the PIN only
  if that fails for a reason other than a refusal. Both are the normal pairing flows. The URL comes
  first because PIN pairing pauses for up to an hour after wrong guesses from anyone on the
  network, which would stall the deck's own pairing. The main process closes pairing as soon as
  the deck is done, and refuses a ticket while the agent window's pairing view is open for another
  device. The deck pairs with `form: 'computer'`.
- **Secrets.** One file, `<AUTHDECK_HOME>/deck/secrets.bin`, sealed with
  `safeStorage.encryptStringAsync` and written atomically. Names follow expo-secure-store's rules,
  so the app's existing names work unchanged. App lock's state (on or off, the passcode's
  hash, wrong tries, the pause) is in the same sealed record, so it can't be deleted or put back
  apart from the secrets it guards. Putting back a whole older copy of the file brings back its
  older state; that is a known limit (see "App lock"). A damaged record (it exists but can't be
  unsealed or parsed, or is in a format this version doesn't know) fails closed with
  `storage-damaged`: the deck can't read any key, so it shows a screen that says its storage is
  damaged, with **Try again** and **Reset deck**. Try again reads the record once more and leaves
  the screen if it opens now (say, after you put back a copy). A passing failure, such as a full
  disk, a permission or I/O error, or a keyring that can't be reached, is `storage-failed`
  instead: the deck says so where it happened ("This computer's disk is full. Free some space,
  then try again.") and never shows the damaged screen. The deck's row in the agent window has a
  **Reset deck** button too. Both ask in a system dialog first (a second ask while it's open joins
  it); resetting forgets the deck's 2FA vault, env set keys and settings on this computer and
  unpairs it. Your 2FA codes come back with the recovery phrase. Before it deletes anything, the
  reset retires the storage in use: later calls are refused, writes still queued are dropped, and
  it waits for a write already on its way to disk, so nothing from before the reset lands after
  it. Either way the deck window closes once you confirm and the agent window shows its device
  list, where **Open a deck here** starts the deck fresh. Reset from the deck page also refuses
  every call from the page with `resetting`, from your confirmation until the reset is done.
- **Files.** `<AUTHDECK_HOME>/deck/files/`, folder 0700 and files 0600, atomic writes with fsync.
  The vault's local copy and env set copies live here; neither holds anything readable without
  the keys.
- **Lock.** `systemPreferences.canPromptTouchID()` and `promptTouchID(reason)` on Macs; the
  passcode is checked in the main process with scrypt (N=2^17, r=8, p=1, 16-byte salt).
- **Focus return.** `agent/src/focusReturn.ts`, called by the action runner before the first
  shortcut or text step of a run from a device paired as `computer`. macOS: `lsappinfo
  visibleProcessList` gives the app in front before the deck, and `open -a` brings it back.
  Windows: the helper walks the window order down from the deck to the first window of another
  app and raises it. X11: `_NET_CLIENT_LIST_STACKING` gives the topmost window of another app
  (skipping minimized windows, panels and docks), and `xdotool windowactivate --sync` raises it.
- **The app.** `app/src/platform/adapters.ts` defines what the engine needs from a device;
  `appRuntime()` picks the phone, computer deck or browser one. The plain browser build keeps its
  sample vault and env sets.

### Wiring

| Element | Where | Handled by |
| --- | --- | --- |
| Open Deck (tray menu) | `desktop/src/main/tray.ts` | `DeckRouting.openFromMenu` (`desktop/src/main/deckRouting.ts`): with `deck/unpaired` there and the deck not paired, shows the agent window's device list and makes no deck window; otherwise arms a ticket if the deck isn't paired (`DeckPairingRequests.openedFromMenu`) and creates or shows the deck window |
| Open a deck here (agent window) | `desktop/src/renderer/renderer.ts` | IPC `authdeck:open-deck`, then `DeckRouting.openFromAgentWindow`: arms a ticket if the deck isn't paired and clears `deck/unpaired` |
| Unpair the deck (agent window) | the deck's device row | `confirmUnpair`: revokes first, then writes `deck/unpaired`, so a revoke that fails leaves no mark; the revoke closes the deck (next row) |
| The deck stops being paired (Unpair, a phone's device list, Reset deck) | main process | the agent's `device.revoked` event for a device saved as `computer`, in `DeckRouting.agentChanged`: destroys the deck window, clears the pairing view request, shows and focuses the agent window |
| Deck row with a computer icon | agent window | `devices[].form === 'computer'` in the agent's config |
| Pairing when the deck opens | deck pairing view | `deck:agent.pairingTicket` (refused with `not-armed` unless a person asked), a new link key, `pairByLink`, falling back to `pairByPin`, then `deck:agent.pairingDone` |
| Pair (no pairing code) and Try again (other failures) | deck pairing view | `deck:agent.askToPairAgain` (native dialog "Pair this deck with AuthDeck Agent?", one at a time); on yes it arms and clears `deck/unpaired`, then the pairing above; Cancel disarms and the failure stays, with no ticket asked for (`DeckPairingFlow.tryAgain`) |
| Pair again (after an unpairing) | deck pairing view | the same dialog and pairing |
| Deck keys | deck | agent `run`; focus return first for shortcut and text steps |
| 2FA key | deck | vault unlock, then `run` text with `secret: true`; where focus can't return (`FocusInfo.supported` false, or the agent answers `unsupported`), `deck:clipboard.writeSecret` with a 30-second clear |
| Unlock with Touch ID or passcode | vault and env sheets | `deck:lock.confirm` |
| App lock switch, passcode | deck settings | `deck:lock.setEnabled`, `deck:lock.setPasscode` |
| Relock | main process | `powerMonitor` `lock-screen` and `suspend`, then `deck:event.relocked`; the deck locks the vault |
| Auto-lock | deck | 5 minutes without use, 1 minute hidden (page visibility and `deck:event.visibility`), then the vault locks and calls `deck:lock.relock` |
| Notice, no-keyring refusal, passcode before setup | deck vault intro, env create and join | `deck:secrets.protection`, `deck:lock.state`, the passcode sheet |
| Make or restore a vault | deck vault screens | the app's vault engine over `deck:secrets.*` and `deck:files.*` |
| Recovery phrase screen | deck | `deck:window.protectContent`, which calls `BrowserWindow.setContentProtection`; not called on Linux, where it answers false |
| Secret surfaces close on lock | deck and phone | the vault engine's `lock()` announces it (`auth/vaultLocked.ts`); restore, add account and env set sheets close; a recovery phrase is covered until an unlock |
| No keyring refusal | deck vault and env setup | `deck:secrets.protection` (`safeStorage.getSelectedStorageBackend()`) |
| Env request | deck | `deck:window.requestAttention`: brings the window forward without taking focus (`showInactive`), and posts a notification naming the set and computer, whose click shows and focuses the deck; main writes the notification's text, so no command line reaches it |
| Env request answers | deck and phone | Allow, Allow for 15 minutes and the other approvals off for 1 second (`APPROVE_WAIT_MS`); focus on a neutral element; Deny first in tab order (`requestButtons`, laid out by `answerLayout`) |
| Join approvals from your own device (vault, env set) | deck and phone | `ApproveDialog`, `EnvJoinApproveSheet`: Answer and Approve off for `APPROVE_WAIT_MS` each time they appear, focus on a neutral element (`ui/requestGuard.tsx`) |
| Damaged storage screen, Reset deck | deck (whole window) | any `deck:secrets.*`, `deck:files.*` or `deck:lock.*` call rejecting with `storage-damaged`; Reset deck calls `deck:deck.askToReset` (system dialog, one at a time), then main closes the deck window, retires the old storage, resets, and shows the agent window's device list, refusing the page's calls with `resetting` until the reset is done |
| Try again (damaged storage screen) | deck (whole window) | `deck:secrets.get('authdeck_link_v1')`, which reads the whole record; resolves: the screen goes |
| A passing storage failure | where the action happened | a call rejecting with `storage-failed`: its message (the cause, such as a full disk) as an ordinary error |
| Reset deck (agent window) | the deck's device row | the same reset, after the same dialog; the deck window closes and the agent window stays on its device list |
| Deck backup export and import | deck settings | the deck session's downloads, through a save dialog; Electron's open dialog |

## How we checked it

On 2026-11-19, on macOS 27.2 with Electron 45.3.3 and Expo SDK 58, from source, with a scratch
`AUTHDECK_HOME` and a test port:

- The web build ran in an Electron window from `authdeck-deck://app` under the CSP above, with no
  CSP violation.
- The agent refused the deck's connection until it accepted the deck's origin; then the deck
  paired by URL and, in a second run, by PIN, and loaded its pages and app icons.
- `safeStorage` sealed and opened data with no Keychain prompt.
- `canPromptTouchID()` returned true.
- A click on an Electron window made the app the front app even with `type: 'panel'` or
  `focusable: false`, so the deck can't avoid taking focus without native code. That is why the
  agent returns focus instead. Returning focus uses the same steps "shortcut in app" keys already
  use, and lets the deck's own text fields work as usual.

## Not verified yet

- Windows and Linux: none of the computer deck has run there yet. Focus return, Windows' data
  protection and the Linux keyrings, content protection, notifications and the deck window all
  need a test machine.
- Focus return on macOS, end to end (a key from the deck typing into TextEdit and into a browser
  field), and that keys from a phone still go straight to the app in front.
- Touch ID prompting (only that it is available was checked), and how a Touch ID prompt over the
  deck interacts with focus return.
- `authdeck env run` answered by the deck, end to end.
- Key sounds in the deck (the files load; playback wasn't heard).
- The deck's frame on a real desktop. The page was checked in a browser with made-up window buttons and
  the calls to the window with a stand-in for it.
- The deck window closing and the agent window coming forward when the deck is unpaired, reset
  or removed from a phone, and Open Deck showing the agent window after an unpairing: checked
  with stand-in windows (`desktop/test/deckRouting.test.ts`), not yet in the running app.

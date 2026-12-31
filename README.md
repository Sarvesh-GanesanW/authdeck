# AuthDeck

AuthDeck turns a spare tablet or phone into a deck of keys for the computer you code on. Tap a key and your computer opens an app, presses a shortcut, runs a command or opens a link.

<p>
  <img src="docs/screenshots/tablet-deck.png" alt="AuthDeck on a tablet" width="58%">
  <img src="docs/screenshots/phone-deck.png" alt="AuthDeck on a phone" width="26%">
</p>

There are two pieces:

- **The app** runs on Android and iOS and shows the keys. It also runs in a browser.
- **AuthDeck Agent** runs on your Mac, Windows or Linux computer and does what the keys ask.

They talk to each other over your own network. There's no account and no server in between, and neither of them reports anything to anybody: no analytics, no crash reports, no check for updates, and no part of Google's services in the Android app. [The privacy policy](app/store/privacy.md) says exactly what goes where.

What is new in each version is in [CHANGELOG.md](CHANGELOG.md).

No phone or tablet? AuthDeck Agent can show the deck in a window on the computer itself. See [Using AuthDeck with no phone](#using-authdeck-with-no-phone).

## What a key can do

- Open an app. The picker lists what's installed on your computer, icons included.
- Press a keyboard shortcut, optionally bringing a specific app to the front first.
- Type a snippet of text.
- Run a command in a new terminal window, or quietly in the background and show you the output and exit code.
- Open a link, a file or a folder.
- Do several of these in a row.

You start with four pages of keys (Code, Git, Run and Apps) set up for VS Code on your platform, and one for 2FA codes. Tap Edit to move keys around, change what they do or add your own. Long-press a key for its menu. AuthDeck can also switch pages on its own when you change apps on your computer.

Keys click when you press them (you can turn that off), a small dot on each key shows how its last run went, and a running command walks a thin line around its key. There are three colour schemes: Paper, Ink and Tide.

## Using AuthDeck with no phone

The computer deck is a window inside AuthDeck Agent with the same pages and keys a phone shows. Open it with “Open Deck” in the menu bar or tray menu, or “Open a deck here” in the agent window. Opening it pairs it with the agent; there's nothing to scan or type. When you unpair it (or reset it, or remove it from a phone), the deck window closes and the agent window shows its device list, where you choose "Open a deck here" or "Pair another device". The deck never pairs by itself: a deck asked to pair any other way asks you first in AuthDeck Agent's "Pair this deck with AuthDeck Agent?", and it makes a new key each time.

- **Keys act on the app you were in.** Clicking the deck brings it to the front, so before a shortcut or typed text the agent switches back to the app you were in, then acts. You'll see the switch, and it takes a moment. On Linux with Wayland no app may switch focus: the deck copies 2FA codes for you to paste, and shortcut and text keys say they can't reach the app.
- **2FA codes.** The deck can hold your authenticator. A vault lives on one device at a time, so moving it to the computer (with your recovery phrase) takes it off your phone, and the deck tells you before it does. Lock it with Touch ID on Macs that have it, or a passcode. It locks again when the computer sleeps (and when the screen locks, on macOS and Windows). App lock stops someone using the deck window; it isn't a barrier against someone with full use of your unlocked account, so lock your computer when you step away.
- **Env sets.** The deck can own a set or be a member of one. `authdeck env run` asks it even with its window closed, and you answer Allow, Deny or Allow for 15 minutes as on a phone. Its notification names the set, never the command.

A phone is safer. On the computer, your 2FA keys and env set keys are protected by the computer's own key store (Keychain, Windows' data protection or your Linux keyring), so anyone who can sign in as you can get at them, and on Windows and Linux so can any program running as you. Linux without a keyring can't hold 2FA codes or env sets. On Linux the deck can't block screenshots, and a copied 2FA code can land in clipboard history or sync tools that AuthDeck's 30-second clear doesn't reach. On Windows and Linux the deck is new and has had little use so far, and Windows Hello isn't offered. [docs/computer-deck.md](docs/computer-deck.md) has the details and the full threat model.

## Send files between your phone and computer

Move photos, videos and any other file between your phone or tablet and your computer, either way, straight over your own network, with no cloud and no account.

- **From the phone:** open your computer's sheet in AuthDeck and tap Photos and videos or Files. On Android you can also tap Share in any app and pick AuthDeck.
- **From the computer:** drop files on the AuthDeck Agent window, use Send files… there or in the tray, or run `authdeck send photo.jpg`. The phone asks before it saves, unless you've told it to save that computer's files without asking.
- **Where they land:** `~/Downloads/AuthDeck` on the computer (you can pick another folder), Downloads/AuthDeck on Android, and Files → On My iPhone → AuthDeck on iPhone and iPad.

Files move in pieces that are each checked, so a dropped Wi-Fi or a restart picks up where it stopped instead of starting over, and nothing is ever overwritten. Only your paired devices can send or fetch files, over an encrypted connection to the computer's own pinned key. Received files are marked as downloaded, so your computer checks apps and scripts from your phone before they run. On Windows, allow AuthDeck Agent through the firewall on private networks. Both sides need version 0.5.0 or newer. [docs/file-transfer.md](docs/file-transfer.md) has how it works and what happens when a device drops off.

## Your deck in Groundwork

[Groundwork](https://authdeck.in) is a work tracker that works with AuthDeck. Open your Groundwork in a browser on the same computer, and its Deck page shows your keys and presses them.

- **You decide.** No website sees your deck until you add its address under Websites in the AuthDeck Agent window and type the PIN shown there. Take it off the list and its browsers are cut off at once.
- **It presses keys and never changes them.** A website sees the name, sign and colour of a key and how its last press went, with the end of what a background command printed. It never sees the command itself, and it can't make or change a key. Your 2FA codes, vault, env sets and files stay out of its reach.
- **Ask here first.** Mark a key that runs a command, and the agent shows you the real command on this computer before a website may run it.
- **Start work and Wrap up.** Choose the project folders in the agent. Groundwork then makes the branch for an item and opens the folder in your editor, and later shows what was done on it.
- **Groundwork on your phone.** Keys such as New item or My work can go on any page of your deck.

Use a current Chrome or Edge; Safari may refuse to connect. Any other website can be added the same way, so add only those you trust with every key it is shown. [docs/agent.md](docs/agent.md#websites-that-show-your-deck) says exactly what a website gets and what it never gets.

## Env sets

An env set keeps a project's `.env` secrets in the project's own git repo, in one file, `.authdeck/<set>.env`. Names are in clear, values are encrypted so that only member phones and tablets (or a computer deck) can open them, and every line is signed by the device that wrote it.

- Your phone approves every release. `authdeck env run -- npm run dev` asks it, and the values go into that one process; no file is written. "Allow for 15 minutes" lets the next runs on that computer go through without a tap.
- The computer never stores a set's key, unless you make the computer deck a member. A lost laptop gives up only ciphertext, plus any `.env` you pulled onto it.
- The file shows variable names and who is in the set (each member is labelled with the person's name and device name), never values.
- Your own devices join with a six-digit check code. A teammate asks to join with a request file in the repo, and you each read your six key words out and the other picks each one from three choices before you approve.
- Removing someone makes a new key and lists the variables to rotate.
- No server needed: the repo carries the file, and the phone talks to the computer over the same encrypted link as the deck. If you'd rather keep it out of the repo, [a Groundwork project can carry it](docs/env.md#groundwork-instead-of-the-repo), locked just the same.

A computer you allow sees the values while the process runs, and for as long as a 15-minute grant lasts. [docs/env.md](docs/env.md) has the file format, every command and the full threat model.

### CLI quick start

`authdeck` ships inside AuthDeck Agent and runs through the app's own CLI mode, so no other program can use the app to run its own code with the app's permissions; "Put the authdeck command on your PATH" in its window adds it. Run it in a git working tree, with the agent running and AuthDeck open on a phone paired with this computer.

```sh
authdeck env init --from .env          # make a set from .env; your phone creates it and becomes its owner
git add .authdeck .gitattributes && git commit -m "Add env set"

authdeck env run -- npm run dev        # your phone approves; values go into npm run dev only
authdeck env push .env.local           # send changes (default file .env); your phone signs them; --prune also removes names
authdeck env pull                      # write .env (mode 0600, quoted so a shell reads it as data); --force replaces one
authdeck env ls                        # sets here, members, your role, open grants, join requests
```

On Windows, a program in the current folder needs `.\` in front (`authdeck env run -- .\build.cmd`).

`run` leaves out variables that make programs load code or turn off TLS checks (`NODE_OPTIONS`, `LD_PRELOAD`, any `GIT_*`, compiler flags and the like), since any member can set them; add `--allow NAME` to use one for that run. To undo a change, set the old value again from your phone rather than reverting the commit. A phone taking a set for the first time checks the file's git history, so protect branches that hold set files against force-push, and take sets from the main branch. A teammate clones the repo and runs `authdeck env init` to ask to join; you each read your six key words out and the other picks each one from three choices before you approve. With several sets in one repo, add `--set <name>`. Exit codes: 77 denied, 75 no device answered in 60 seconds (or too many requests just now), 73 `pull` found the file already there, 65 the set file or your `.env` was refused; `run` otherwise exits with its command's code. The full list is in [docs/env.md](docs/env.md#exit-codes).

## Install

### On your computer

Download AuthDeck Agent from its [releases on GitHub](https://github.com/Sarvesh-GanesanW/authdeck/releases), which also list each file's SHA-256:

| System | File |
| --- | --- |
| macOS, Apple silicon | `AuthDeck-Agent-<version>-mac-arm64.dmg` |
| macOS, Intel | `AuthDeck-Agent-<version>-mac-x64.dmg` |
| Windows | `AuthDeck-Agent-<version>-win-x64.exe` |
| Linux | `AuthDeck-Agent-<version>-linux-x86_64.AppImage` or `AuthDeck-Agent-<version>-linux-amd64.deb` |

The builds aren't signed with paid certificates, so the first launch takes an extra click:

- **macOS:** open the app once, then go to System Settings › Privacy & Security and click Open Anyway. macOS will also ask you to turn on AuthDeck Agent under Accessibility. Shortcuts and typing need that, while opening apps, links and commands work without it. If it asks about incoming network connections, allow them.
- **Windows:** when SmartScreen stops it, click More info, then Run anyway. When the firewall asks, allow it on private networks.
- **Linux:** shortcuts and typing need `xdotool` on X11, or `wtype` or `ydotool` on Wayland. [docs/agent.md](docs/agent.md) has the details for each desktop.

Closing the window keeps the agent running in the menu bar (or the tray on Windows and Linux). On a Linux desktop without a tray, open AuthDeck again to see the window, and quit under its gear. It can start when you sign in; there's a switch at the bottom of its window.

The app refuses any launch argument it doesn't use itself and exits; on Linux `--no-sandbox` is allowed, because the AppImage needs it on some distributions (Ubuntu 24.04, for one; [the .deb is the better choice there](docs/computer-deck.md#on-linux)). AuthDeck Agent doesn't defend against other programs running as you on the same computer: such a program can change its settings and paired devices in `~/.authdeck`. Keep the computer free of malware.

If you'd rather run it in a terminal, the agent is also a single Node script. See [docs/agent.md](docs/agent.md).

### On your tablet or phone

- **Android:** on the device, download the APK from [authdeck.in/authdeck](https://authdeck.in/authdeck#download) and open it. Android will ask you to allow installs from your browser first.
- **iPhone and iPad:** [authdeck.in/authdeck](https://authdeck.in/authdeck#download) has an unsigned IPA for sideloading tools that sign it with your own Apple ID, or you can build it with Xcode (see below).

### Updating

Install the new version over the old one, on the computer and on the phone or tablet. Your keys, settings, codes and paired devices stay.

### Pairing

Open the agent on your computer. It shows a QR code and a six-digit PIN. In the app, tap Scan QR code, or pick your computer from the list and type the PIN. Both devices need to be on the same Wi-Fi. Some routers and guest networks keep devices apart even then: connect the computer to your phone's hotspot and scan the QR code.

## Screenshots

Editing a key. On a phone the editor opens as a sheet instead.

![Editing a key on a tablet](docs/screenshots/tablet-edit.png)

The Ink colour scheme, and AuthDeck Agent with two devices paired and waiting to pair the first one.

<p>
  <img src="docs/screenshots/tablet-ink.png" alt="The deck in the Ink colour scheme" width="40%">
</p>

<p>
  <img src="docs/screenshots/desktop-main.png" alt="AuthDeck Agent with two paired devices" width="49%">
  <img src="docs/screenshots/desktop-pair.png" alt="AuthDeck Agent waiting to pair" width="49%">
</p>

## Building from source

You need Node 22 or newer. For the mobile app you also need the Android SDK (with JDK 21) or Xcode.

```sh
# The agent on its own (CLI), with its tests
cd agent
npm install
npm test
npm run build            # writes dist/authdeck-agent.cjs

# The desktop app
cd desktop
npm install              # also run npm install in ../agent and ../app: both are built into it
npm start                # build and run it
npm run dist:mac         # or dist:win, dist:linux; the installers land in dist/

# The mobile app
cd app
npm install
npx expo start           # dev server; press w for the browser version
npx expo prebuild -p android && (cd android && ./gradlew assembleRelease)
npx expo prebuild -p ios && (cd ios && pod install)   # then open ios/AuthDeck.xcworkspace in Xcode
```

Release APKs are signed with your own key when you set the `AUTHDECK_UPLOAD_*` values in `~/.gradle/gradle.properties` (see [app/plugins/withReleaseSigning.js](app/plugins/withReleaseSigning.js)). Without them they fall back to the debug key, which is fine for trying things out.

The app and the agent share one message format. `agent/src/protocol.ts` and `app/src/protocol.ts` have to stay identical, and `node scripts/check-protocol.mjs` checks that they do.

## How it's laid out

```
app/       the Expo app for Android, iOS and the browser
agent/     the agent: pairing, the WebSocket server and every action for macOS, Windows and Linux
desktop/   AuthDeck Agent, the Electron app that wraps the agent with a window and a tray icon
docs/      the guides for the agent, the authenticator, env sets, the computer deck and file transfer, how to make a release, and the screenshots
site/      the website, its build and how it's published (site/README.md)
scripts/   repo checks
tools/     go through the screens of the app and of AuthDeck Agent in a browser, measure them and take the pictures here
```

## Security

The connection between the app and the agent is encrypted, and both ends prove who they are: pairing by QR code or PIN exchanges keys, each PIN attempt is one guess, and three wrong PINs bring a new PIN and a pause. A paired device can run commands as you, so only pair devices you own, and unpair a lost one from the agent window. [docs/agent.md](docs/agent.md#security) has the details. A website can press your keys only if you put it on the list in the agent window, and [can do nothing more than that](docs/agent.md#the-promise). For env sets, see [Threat model and limits](docs/env.md#threat-model-and-limits). For the computer deck, see [its threat model](docs/computer-deck.md#threat-model). For file transfer, see [its threat model](docs/file-transfer.md#threat-model).

## Credits

- [Geist and Geist Mono](https://github.com/vercel/geist-font) by Vercel, the type of the app and of AuthDeck Agent, under the SIL Open Font License (`app/assets/fonts/OFL-Geist.txt`).
- [Lucide](https://github.com/lucide-icons/lucide), the signs in the app and in AuthDeck Agent, under the ISC License (`desktop/src/renderer/lucide-LICENSE.txt`). Some of them come from [Feather](https://github.com/feathericons/feather) by Cole Bemis, under the MIT License.
- The website uses [Pixelify Sans](https://github.com/eifetx/Pixelify-Sans) by Stefie Justprince and [IBM Plex Mono](https://github.com/IBM/plex), both under the SIL Open Font License, and [pixelarticons](https://github.com/halfmage/pixelarticons) by Gerrit Halfmann, under the MIT License.
- The connection, the codes and the env sets rest on [noble](https://paulmillr.com/noble/) and [scure](https://github.com/paulmillr/scure-bip39) by Paul Miller. The app is made with [Expo](https://github.com/expo/expo), [React Native](https://github.com/facebook/react-native), [React Native for Web](https://github.com/necolas/react-native-web) and [Zustand](https://github.com/pmndrs/zustand), and AuthDeck Agent with [Electron](https://github.com/electron/electron) and [ws](https://github.com/websockets/ws). All of them are under the MIT License.
- On Android the app reads QR codes with [ZXing](https://github.com/zxing/zxing), under the Apache License 2.0.
- The key sounds are synthesised by [app/scripts/gen-sounds.mjs](app/scripts/gen-sounds.mjs).

## Support

AuthDeck is free, with no ads and no account. If it's useful to you, you can [buy me a coffee](https://buymeacoffee.com/adultcudi).

## License

AuthDeck is under the Functional Source License, version 1.1, MIT Future License (FSL-1.1-MIT). You may read, use, change and self-host it for free, for yourself or your company. You may not offer it, or a product built from it, as a commercial product or service that competes with AuthDeck. Two years after each release is published, that release is also available under the MIT License. The full terms are in [LICENSE](LICENSE).

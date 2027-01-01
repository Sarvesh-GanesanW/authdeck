# AuthDeck

[AuthDeck](https://authdeck.in) is where a team plans its work and gives it the go-ahead: boards, sprints and documents on your computer, approvals on your phone.

This repository is the open source security core. It holds the code that decides who gets in, what leaves a device and what your phone has to say yes to, so that anybody can read it, try to break it and tell us.

Found a hole? Please [tell us in private](https://github.com/Sarvesh-GanesanW/authdeck/security/advisories/new). [SECURITY.md](SECURITY.md) says how.

## What to look at

| Part | Where | More about it |
| --- | --- | --- |
| Pairing a phone with a computer, and the encrypted connection between them | `agent/src/link` | [docs/agent.md](docs/agent.md#security) |
| Two-factor codes and the vault with its 12 recovery words | `agent/src/vault` | [docs/authenticator.md](docs/authenticator.md) |
| `.env` secrets that open only after a yes on a phone | `agent/src/envcore`, `agent/src/env` | [docs/env.md](docs/env.md#threat-model-and-limits) |
| Files that go straight from one device to the other | `agent/src/transfer` | [docs/file-transfer.md](docs/file-transfer.md#threat-model) |

In short:

- Both ends prove who they are. Pairing by QR code or PIN exchanges keys, each PIN attempt is one guess, and three wrong PINs bring a new PIN and a pause.
- Secrets are locked on the device that owns them. The values of an env set are encrypted for its members only, and every line is signed by the device that wrote it.
- Files move in pieces that are each checked, and only between paired devices.
- There are no analytics and no crash reports in this code.

What it does not do: it doesn't defend against other programs that run as you on the same computer. Such a program can change the settings in `~/.authdeck`. A paired device can run commands as you, so only pair devices you own.

## Using AuthDeck

You don't need this repository for that. AuthDeck opens soon at [authdeck.in](https://authdeck.in).

The `app` and `desktop` folders are the programs this code was first written for. They still build and run, and they are the easiest way to try the security core on your own devices.

## Building from source

You need Node 22 or newer. For the mobile app you also need the Android SDK (with JDK 21) or Xcode.

```sh
# The core with its tests
cd agent
npm install
npm test

# The desktop program
cd desktop
npm install              # also run npm install in ../agent and ../app: both are built into it
npm start

# The mobile app
cd app
npm install
npx expo start           # press w for the browser version
```

`agent/src/protocol.ts` and `app/src/protocol.ts` have to stay identical, and `node scripts/check-protocol.mjs` checks that they do.

## Credits

- The connection, the codes and the env sets rest on [noble](https://paulmillr.com/noble/) and [scure](https://github.com/paulmillr/scure-bip39) by Paul Miller, under the MIT License.
- [Geist and Geist Mono](https://github.com/vercel/geist-font) by Vercel, the type of the app and of the desktop program, under the SIL Open Font License (`app/assets/fonts/OFL-Geist.txt`).
- [Lucide](https://github.com/lucide-icons/lucide), the signs in the app and in AuthDeck Agent, under the ISC License (`desktop/src/renderer/lucide-LICENSE.txt`). Some of them come from [Feather](https://github.com/feathericons/feather) by Cole Bemis, under the MIT License.
- The app is made with [Expo](https://github.com/expo/expo), [React Native](https://github.com/facebook/react-native), [React Native for Web](https://github.com/necolas/react-native-web) and [Zustand](https://github.com/pmndrs/zustand), and AuthDeck Agent with [Electron](https://github.com/electron/electron) and [ws](https://github.com/websockets/ws). All of them are under the MIT License.
- On Android the app reads QR codes with [ZXing](https://github.com/zxing/zxing), under the Apache License 2.0.
- The key sounds are synthesised by [app/scripts/gen-sounds.mjs](app/scripts/gen-sounds.mjs).

## Support

If this is useful to you, you can [buy me a coffee](https://buymeacoffee.com/adultcudi).

## License

AuthDeck is under the Functional Source License, version 1.1, MIT Future License (FSL-1.1-MIT). You may read, use, change and self-host it for free, for yourself or your company. You may not offer it, or a product built from it, as a commercial product or service that competes with AuthDeck. Two years after each release is published, that release is also available under the MIT License. The full terms are in [LICENSE](LICENSE).

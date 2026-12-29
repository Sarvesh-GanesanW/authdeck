# Making a release

Every file of a release carries the same version and comes from the same commit. A release can also be
for one side only: 0.6.2 was for phones and tablets, and AuthDeck Agent stayed at 0.6.1. Then only the files
of that side are built and swapped on the website, and only their version goes up.

The website of AuthDeck is part of Groundwork now: its pages and the downloads are published from
there. The `site/` folder here is kept only for its history, and `site/deploy.sh` stops at once.

Before you start: the version stands in `agent/package.json`, `app/package.json`, `desktop/package.json`
and `app/app.json`, with `ios.buildNumber` and `android.versionCode` one higher than in the last release.
`CHANGELOG.md` says what is new.

Get the source with git, not by copying a folder from a Windows computer: git gives the shell scripts
the line ends a Mac and Linux need. Then install the packages in all three folders, because AuthDeck
Agent is built from all of them:

```sh
(cd agent && npm ci) && (cd app && npm ci) && (cd desktop && npm ci)
```

## Licence texts

What is given away carries the licences of what it is made with, in a file named
`THIRD-PARTY-LICENCES.txt` for each of the three programs. The installers put it beside AuthDeck Agent,
the deb also into `/usr/share/doc/authdeck-agent-desktop/`, and the app shows its own under Settings,
Licences. After installing or updating a package, write the texts again and commit them:

```sh
node scripts/licences.mjs
```

The tests of each folder fail while a shipped package is missing from its text. The native libraries of
the app are read from a table in the script, because Gradle and CocoaPods resolve them. Before a release
of the app, check the table against what they really take:

```sh
(cd app/android && ./gradlew :app:dependencies --configuration releaseRuntimeClasspath > dependencies.txt)
node scripts/licences.mjs --gradle app/android/dependencies.txt
node scripts/licences.mjs --pods app/ios/Podfile.lock
```

`app/android` and `app/ios` are there once a release script has run (`expo prebuild` makes them).

## The files

| File in `dist/` | Where | Command |
| --- | --- | --- |
| `AuthDeck-Agent-<version>-win-x64.exe` | Windows | `cd desktop && npm run dist:win -- --publish never` |
| `AuthDeck-Agent-<version>-linux-x86_64.AppImage`<br>`AuthDeck-Agent-<version>-linux-amd64.deb` | Linux | `cd desktop && npm run dist:linux -- --publish never` |
| `AuthDeck-Agent-<version>-mac-arm64.dmg`<br>`AuthDeck-Agent-<version>-mac-x64.dmg` | the Mac with the certificate "AuthDeck Local Signing" in its keychain | `cd desktop && npm run dist:mac:local -- --publish never` |
| `AuthDeck-<version>-android.apk`<br>`AuthDeck-<version>-android-arm64.apk`<br>(and `AuthDeck-<version>-android.aab` for Google Play) | the computer with the upload key, Android SDK and JDK 21 | `cd app && npm run release:android` |
| `AuthDeck-<version>-ios-unsigned.ipa` | a Mac with Xcode and CocoaPods | `cd app && env -u APPLE_TEAM_ID npm run release:ios` |

The AppImage is packed without the old libraries electron-builder would put in its `usr/lib`, several
of them under the GPL or LGPL, and the Linux build fails if one is there again
(`desktop/scripts/appImage.mjs`).

Check before you publish:

- **Android:** the script prints who signed each package. It has to be `CN=DevDeck` with the SHA-256 in
  [app/store/README.md](../app/store/README.md#signing), never `CN=Android Debug`: Android refuses an
  update signed by another key, and people would have to delete the app and lose what is in it.
- **Android and iPhone:** both scripts end with `app/scripts/look-into-app.mjs`, which opens the finished
  packages and stops when a part of Google's services or the home folder of the computer is in one. The
  privacy policy promises the first, so don't publish a package it stops at. For any other file:
  `node app/scripts/look-into-app.mjs FILE`.
- **Mac:** sign with the same certificate as last time. macOS remembers the Accessibility permission by
  it, so with another one people have to allow AuthDeck Agent again. `codesign --verify --deep --strict
  "dist/mac-arm64/AuthDeck Agent.app"` says nothing when all is well.
- **All:** put the files into one `dist/` and note the size and the SHA-256 of each for the download
  page.

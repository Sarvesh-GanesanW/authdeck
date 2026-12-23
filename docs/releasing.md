# Making a release

Every file of a release carries the same version and comes from the same commit. The website's build
(`node site/build.mjs`) stops when one of the eight files below is missing from `dist/`.

Before you start: the version stands in `agent/package.json`, `app/package.json`, `desktop/package.json`
and `app/app.json`, with `ios.buildNumber` and `android.versionCode` one higher than in the last release.
`CHANGELOG.md` says what is new.

Get the source with git, not by copying a folder from a Windows computer: git gives the shell scripts
the line ends a Mac and Linux need. Then install the packages in all three folders, because AuthDeck
Agent is built from all of them:

```sh
(cd agent && npm ci) && (cd app && npm ci) && (cd desktop && npm ci)
```

| File in `dist/` | Where | Command |
| --- | --- | --- |
| `AuthDeck-Agent-<version>-win-x64.exe` | Windows | `cd desktop && npm run dist:win -- --publish never` |
| `AuthDeck-Agent-<version>-linux-x86_64.AppImage`<br>`AuthDeck-Agent-<version>-linux-amd64.deb` | Linux | `cd desktop && npm run dist:linux -- --publish never` |
| `AuthDeck-Agent-<version>-mac-arm64.dmg`<br>`AuthDeck-Agent-<version>-mac-x64.dmg` | the Mac with the certificate "AuthDeck Local Signing" in its keychain | `cd desktop && npm run dist:mac:local -- --publish never` |
| `AuthDeck-<version>-android.apk`<br>`AuthDeck-<version>-android-arm64.apk`<br>(and `AuthDeck-<version>-android.aab` for Google Play) | the computer with the upload key, Android SDK and JDK 21 | `cd app && npm run release:android` |
| `AuthDeck-<version>-ios-unsigned.ipa` | a Mac with Xcode and CocoaPods | `cd app && env -u APPLE_TEAM_ID npm run release:ios` |

Check before you publish:

- **Android:** the script prints who signed each package. It has to be `CN=DevDeck` with the SHA-256 in
  [app/store/README.md](../app/store/README.md#signing), never `CN=Android Debug`: Android refuses an
  update signed by another key, and people would have to delete the app and lose what is in it.
- **Mac:** sign with the same certificate as last time. macOS remembers the Accessibility permission by
  it, so with another one people have to allow AuthDeck Agent again. `codesign --verify --deep --strict
  "dist/mac-arm64/AuthDeck Agent.app"` says nothing when all is well.
- **All:** put the files into one `dist/`, then run `node site/build.mjs`. It writes the page with the
  sizes and the SHA-256 of each file, and `site/deploy.sh` publishes it.

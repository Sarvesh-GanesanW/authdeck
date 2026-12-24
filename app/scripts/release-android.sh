#!/usr/bin/env bash
# Builds a signed Play Store bundle (.aab) and two sideloadable .apk files into ../../dist: one for every
# device, and a much smaller one for 64-bit ARM, which nearly all phones and tablets have.
# Signing comes from AUTHDECK_UPLOAD_* in ~/.gradle/gradle.properties (see plugins/withReleaseSigning.js);
# without them Gradle signs with the debug key, which Google Play rejects.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$(cd "$APP_DIR/.." && pwd)/dist"
GRADLE_PROPS="$HOME/.gradle/gradle.properties"
# Prebuild --clean drops android/local.properties, so Gradle finds the SDK through ANDROID_HOME.
SDK_DIR="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
export ANDROID_HOME="$SDK_DIR"

cd "$APP_DIR"
VERSION="$(node -p "require('./app.json').expo.version")"
AAB_OUT="$DIST_DIR/AuthDeck-$VERSION-android.aab"
APK_OUT="$DIST_DIR/AuthDeck-$VERSION-android.apk"
ARM64_OUT="$DIST_DIR/AuthDeck-$VERSION-android-arm64.apk"

if ! grep -q '^AUTHDECK_UPLOAD_STORE_FILE=' "$GRADLE_PROPS" 2>/dev/null; then
  echo "warning: AUTHDECK_UPLOAD_STORE_FILE is not set in $GRADLE_PROPS; this build will be signed with the debug key and Google Play will reject it." >&2
fi

npx expo prebuild --clean --platform android --no-install
(cd android && ./gradlew bundleRelease assembleRelease)

mkdir -p "$DIST_DIR"
cp android/app/build/outputs/bundle/release/app-release.aab "$AAB_OUT"
cp android/app/build/outputs/apk/release/app-release.apk "$APK_OUT"
# R8 shortens the names of classes; this list has the real ones, for the look into the packages below.
MAPPING="android/app/build/outputs/mapping/release/mapping.txt"

# The same package once more with one architecture; it lands on the same path, so the copies come first.
(cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a)
cp android/app/build/outputs/apk/release/app-release.apk "$ARM64_OUT"

# Only certificates are read here, so no passwords are involved. The .aab is jar-signed, which
# keytool reads; the .apk carries v2/v3 signatures only, which need apksigner.
echo
echo "Bundle signed by:"
keytool -printcert -jarfile "$AAB_OUT" | grep -E '^Owner:|SHA256:' | sed 's/^[[:space:]]*/  /'

APKSIGNER="$(ls -d "$SDK_DIR"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1 || true)"
if [[ -n "$APKSIGNER" ]]; then
  for apk in "$APK_OUT" "$ARM64_OUT"; do
    echo "$(basename "$apk") signed by:"
    "$APKSIGNER" verify --print-certs "$apk" | grep -E 'certificate DN|SHA-256 digest' | sed 's/^/  /'
  done
else
  echo "apksigner not found under $SDK_DIR/build-tools; skipped the APK certificate check." >&2
fi

# Stops here when a part of Google's services or the home folder of this computer is in a package.
echo
node scripts/look-into-app.mjs "$AAB_OUT" "$APK_OUT" "$ARM64_OUT" "$MAPPING"

echo
echo "Wrote:"
echo "  $AAB_OUT"
echo "  $APK_OUT"
echo "  $ARM64_OUT"

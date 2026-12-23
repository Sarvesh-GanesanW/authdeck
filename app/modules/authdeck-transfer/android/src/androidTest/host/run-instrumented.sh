#!/usr/bin/env bash
# Runs the module's instrumented tests on one emulator against the spike agent on this machine.
#
#   run-instrumented.sh <emulator-serial> <scratch-dir>
#
# Needs: a booted emulator (start it headless: -no-window -no-audio -no-boot-anim), and the test
# APK built from a prebuilt app: (cd app/android && ./gradlew :authdeck-transfer:assembleDebugAndroidTest).
# Every adb call names the serial, so a phone plugged in is never touched. The harness listens on
# 127.0.0.1 only, on 47700 and 47701 unless HARNESS_PORT and HARNESS_CONTROL_PORT (47700-47789) say otherwise.
set -euo pipefail

SERIAL="${1:?Pass the emulator serial, for example emulator-5580}"
SCRATCH="${2:?Pass a scratch directory for the harness}"
[[ "$SERIAL" == emulator-* ]] || { echo "Refusing: $SERIAL is not an emulator." >&2; exit 2; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODULE_DIR="$(cd "$HERE/../../.." && pwd)"
APK="$MODULE_DIR/build/outputs/apk/androidTest/debug/authdeck-transfer-debug-androidTest.apk"
PACKAGE="dev.authdeck.transfer.test"
RUNNER="$PACKAGE/androidx.test.runner.AndroidJUnitRunner"
ADB="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
adb_() { "$ADB" -s "$SERIAL" "$@"; }
TRANSFER_PORT="${HARNESS_PORT:-47700}"
CONTROL_PORT="${HARNESS_CONTROL_PORT:-47701}"
# The emulator reaches this machine's loopback as 10.0.2.2.
HARNESS_URL="http://10.0.2.2:$CONTROL_PORT"

mkdir -p "$SCRATCH"
node "$HERE/agent-harness.mts" --dir "$SCRATCH/agent" --port "$TRANSFER_PORT" --control-port "$CONTROL_PORT" >"$SCRATCH/harness.log" 2>&1 &
HARNESS=$!
trap 'kill $HARNESS 2>/dev/null || true' EXIT
for _ in $(seq 1 50); do grep -q "control port" "$SCRATCH/harness.log" && break; sleep 0.1; done

adb_ install -r -t -g "$APK" >/dev/null
adb_ shell pm grant "$PACKAGE" android.permission.POST_NOTIFICATIONS
# Inside the emulator only: keep its (invisible) screen on and unlocked, so the test app counts as visible.
adb_ shell svc power stayon true
adb_ shell input keyevent KEYCODE_WAKEUP
adb_ shell wm dismiss-keyguard

status=0
echo "== suite"
adb_ shell am instrument -w -r -e harness "$HARNESS_URL" -e class dev.authdeck.transfer.TransferInstrumentedTest,dev.authdeck.transfer.DownloadSpaceInstrumentedTest "$RUNNER" | tee "$SCRATCH/suite.txt" | grep -E "stream=|INSTRUMENTATION_CODE|OK \(|FAILURES|Tests run|shortMsg|test=" || true
grep -q "OK (" "$SCRATCH/suite.txt" || status=1

echo "== resume after kill, step 1 (the process kills itself mid-upload)"
adb_ shell am instrument -w -r -e harness "$HARNESS_URL" -e resumeStep 1 -e class 'dev.authdeck.transfer.ResumeAfterKillTest#step1StartsAnUploadAndKillsTheProcess' "$RUNNER" >"$SCRATCH/resume1.txt" || true
grep -E "stream=|shortMsg" "$SCRATCH/resume1.txt" || true
grep -q "killing the process" "$SCRATCH/resume1.txt" || status=1

echo "== resume after kill, step 2"
adb_ shell am instrument -w -r -e harness "$HARNESS_URL" -e resumeStep 2 -e class 'dev.authdeck.transfer.ResumeAfterKillTest#step2ResumesWhatTheKilledProcessLeft' "$RUNNER" | tee "$SCRATCH/resume2.txt" | grep -E "stream=|OK \(|FAILURES|shortMsg" || true
grep -q "OK (" "$SCRATCH/resume2.txt" || status=1

adb_ shell svc power stayon false
exit $status

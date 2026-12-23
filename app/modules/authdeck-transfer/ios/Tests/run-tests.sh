#!/bin/bash
# Runs the transfer engine's XCTests on a headless iOS simulator: unit tests, then the integration
# tests against the spike server on 127.0.0.1:47710/47711 by default (300 MiB both ways, a wrong pin, and a
# transfer killed midway and resumed, in both directions).
#
# Never opens Simulator.app: the device is booted with simctl and driven by xcodebuild only.
# Without FT_SIM_UDID it creates its own simulator and deletes it at the end.
#
# Usage: Tests/run-tests.sh            (from anywhere)
#   FT_SIM_UDID=<udid>   use an existing simulator (it is shut down at the end)
#   FT_SOURCE_MIB=300    size of the test file
#   FT_RELEASE=1         build optimized (as the app ships) for the throughput numbers
#   FT_PORT=47710 FT_CONTROL_PORT=47711   the spike server's ports (47710–47789)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
package_dir="$(dirname "$here")"
if [[ "$(xcode-select -p)" == /Library/Developer/CommandLineTools* ]]; then
  export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
fi

source_mib="${FT_SOURCE_MIB:-300}"
transfer_port="${FT_PORT:-47710}"
control_port="${FT_CONTROL_PORT:-47711}"
work="$(mktemp -d "${TMPDIR:-/tmp}/authdeck-transfer-tests.XXXXXX")"
derived="$work/derived-data"
results="$work/results"
mkdir -p "$work/agent-home" "$work/agent-receive" "$results"
chmod 700 "$work/agent-home"

server_pid=""
created_udid=""
udid="${FT_SIM_UDID:-}"

cleanup() {
  [[ -n "$server_pid" ]] && kill "$server_pid" 2>/dev/null || true
  if [[ -n "$udid" ]]; then xcrun simctl shutdown "$udid" 2>/dev/null || true; fi
  if [[ -n "$created_udid" ]]; then xcrun simctl delete "$created_udid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

echo "== test file: $source_mib MiB of random bytes"
head -c "$((source_mib * 1024 * 1024))" /dev/urandom > "$work/source.bin"
source_sha="$(shasum -a 256 "$work/source.bin" | cut -d' ' -f1)"

echo "== spike server on 127.0.0.1:$transfer_port (transfer) and $control_port (control)"
node "$here/Integration/serve-spike.mjs" --home "$work/agent-home" --receive-dir "$work/agent-receive" \
  --port "$transfer_port" --control-port "$control_port" > "$work/server.log" 2>&1 &
server_pid=$!
for _ in $(seq 1 100); do grep -q "control port" "$work/server.log" && break; sleep 0.1; done
grep -q "control port" "$work/server.log" || { cat "$work/server.log"; exit 1; }

if [[ -z "$udid" ]]; then
  runtime="$(xcrun simctl list runtimes -j | python3 -I -c 'import json,sys; r=[x for x in json.load(sys.stdin)["runtimes"] if x["platform"]=="iOS" and x["isAvailable"]]; print(r[-1]["identifier"])')"
  udid="$(xcrun simctl create "authdeck-transfer-tests" "iPhone 17" "$runtime")"
  created_udid="$udid"
fi
echo "== simulator $udid (headless)"
xcrun simctl boot "$udid" 2>/dev/null || true
xcrun simctl bootstatus "$udid" -b > /dev/null

export TEST_RUNNER_FT_CONTROL_URL="http://127.0.0.1:$control_port"
export TEST_RUNNER_FT_WORK_DIR="$work"
export TEST_RUNNER_FT_SOURCE_SHA256="$source_sha"

optimized=()
[[ -n "${FT_RELEASE:-}" ]] && optimized=(-configuration Release ENABLE_TESTABILITY=YES)

xcb() {
  xcodebuild "$@" -scheme AuthdeckTransferEngine -destination "id=$udid" -derivedDataPath "$derived" ${optimized[@]+"${optimized[@]}"}
}

summary() { grep -E "Executed [0-9]+ test|error:|THROUGHPUT|RESUME|KILL after" "$1" | grep -v "^\s*$" || true; }

cd "$package_dir"
echo "== build"
xcb build-for-testing > "$results/build.log" 2>&1 || { tail -40 "$results/build.log"; exit 1; }

run_phase() {
  local phase="$1" only="$2" expect_crash="${3:-}"
  echo "== $phase"
  local status=0
  # No diagnostics collection: xcodebuild gathers it with `xcrun simctl` in a process that does
  # not get DEVELOPER_DIR, which fails ("unable to find utility simctl") when xcode-select points
  # at the Command Line Tools, and the kill phases' crash is intended anyway.
  TEST_RUNNER_FT_PHASE="$phase" xcb test-without-building -collect-test-diagnostics never -only-testing:"$only" > "$results/$phase.log" 2>&1 || status=$?
  summary "$results/$phase.log"
  if [[ -n "$expect_crash" ]]; then
    grep -q "KILL after" "$results/$phase.log" || { echo "FAIL: $phase did not reach the kill"; tail -30 "$results/$phase.log"; exit 1; }
    # xcodebuild's own word that the test process died, so a kill that did not happen can't pass.
    grep -q "unexpected exit, crash" "$results/$phase.log" || { echo "FAIL: $phase was not killed"; tail -30 "$results/$phase.log"; exit 1; }
    echo "killed: the test process died mid-transfer"
  elif [[ $status -ne 0 ]]; then
    echo "FAIL: $phase"; tail -40 "$results/$phase.log"; exit 1
  fi
}

run_phase unit EngineTests
run_phase main IntegrationTests/TransferIntegrationTests
run_phase kill-upload IntegrationTests/TransferIntegrationTests/testUploadKilledMidway crash
run_phase resume-upload IntegrationTests/TransferIntegrationTests/testUploadResumesAfterTheAppWasKilled
run_phase kill-download IntegrationTests/TransferIntegrationTests/testDownloadKilledMidway crash
run_phase resume-download IntegrationTests/TransferIntegrationTests/testDownloadResumesAfterTheAppWasKilled
echo "== all passed"

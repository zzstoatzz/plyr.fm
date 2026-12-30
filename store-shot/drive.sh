#!/bin/bash
# drive.sh <name> <app> [tests...]: a fresh simulator, the app, the tests and their pictures
set -uo pipefail
N=$1; A=$2; shift 2
U=$(xcrun simctl create "store-$N" "iPhone 17 Pro Max" "$(xcrun simctl list runtimes | grep -oE 'com.apple.CoreSimulator.SimRuntime.iOS-26-[0-9]+' | sort -V | tail -1)")
xcrun simctl boot "$U"; xcrun simctl bootstatus "$U" -b > /dev/null
xcrun simctl status_bar "$U" override --time 9:41 --batteryState discharging --batteryLevel 100 --wifiBars 3 --cellularBars 4 --cellularMode active --operatorName ""
xcrun simctl ui "$U" appearance dark
xcrun simctl install "$U" "$A"
mkdir -p "shots/$N"
ONLY=(); for t in "$@"; do ONLY+=("-only-testing:Try/TryTests/$t"); done
xcodebuild test-without-building -project store-shot/uitests/Try.xcodeproj -scheme Try -destination "id=$U" -derivedDataPath "$RUNNER_TEMP/uidd" -resultBundlePath "$RUNNER_TEMP/$N.xcresult" ${ONLY[@]+"${ONLY[@]}"} > "shots/$N/log.txt" 2>&1
grep -E "^TRY.*(PASS|FAIL)|Test Case.*(passed|failed)" "shots/$N/log.txt"
xcrun xcresulttool export attachments --path "$RUNNER_TEMP/$N.xcresult" --output-path "shots/$N/pictures" > /dev/null
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i plyr || echo "no crash reports"
xcrun simctl shutdown "$U"

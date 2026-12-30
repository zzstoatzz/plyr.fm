#!/bin/bash
# drive.sh <name> <app> <text size> [tests...]: a fresh simulator at that text size, the app, the tests and their pictures
set -uo pipefail
N=$1; A=$2; SIZE=$3; shift 3
U=$(xcrun simctl create "big-$N" "iPhone 17 Pro" "$(xcrun simctl list runtimes | grep -oE 'com.apple.CoreSimulator.SimRuntime.iOS-26-[0-9]+' | sort -V | tail -1)")
xcrun simctl boot "$U"; xcrun simctl bootstatus "$U" -b > /dev/null
xcrun simctl ui "$U" content_size "$SIZE"
[ "${DARK:-}" ] && xcrun simctl ui "$U" appearance dark
xcrun simctl install "$U" "$A"
mkdir -p "shots/$N"
ONLY=(); for t in "$@"; do ONLY+=("-only-testing:Try/TryTests/$t"); done
xcodebuild test-without-building -project large-text/uitests/Try.xcodeproj -scheme Try -destination "id=$U" -derivedDataPath "$RUNNER_TEMP/uidd" -resultBundlePath "$RUNNER_TEMP/$N.xcresult" ${ONLY[@]+"${ONLY[@]}"} > "shots/$N/log.txt" 2>&1
grep -E "^TRY.*(PASS|FAIL)|Test Case.*(passed|failed)" "shots/$N/log.txt"
xcrun xcresulttool export attachments --path "$RUNNER_TEMP/$N.xcresult" --output-path "shots/$N/pictures" > /dev/null
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i plyr || echo "no crash reports"
xcrun simctl shutdown "$U"

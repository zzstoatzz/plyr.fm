#!/bin/bash
# drive.sh <name> <app> <tests...>: a fresh simulator, the app, those tests, their pictures and a film
set -uo pipefail
N=$1; A=$2; shift 2
U=$(xcrun simctl create "try-$N" "${DEVICE:-iPhone 17 Pro}" "$(xcrun simctl list runtimes | grep -oE "com.apple.CoreSimulator.SimRuntime.iOS-${IOS:-26}-[0-9]+" | sort -V | tail -1)")
xcrun simctl boot "$U"; xcrun simctl bootstatus "$U" -b > /dev/null
[ "${SIZE:-}" ] && xcrun simctl ui "$U" content_size "$SIZE"
[ "${DARK:-}" ] && xcrun simctl ui "$U" appearance dark
xcrun simctl install "$U" "$A"
mkdir -p "shots/$N"
xcrun simctl io "$U" recordVideo --codec h264 --force "shots/$N/film.mp4" > /dev/null 2>&1 & V=$!
ONLY=(); for t in "$@"; do ONLY+=("-only-testing:Try/TryTests/$t"); done
xcodebuild test-without-building -project silent/uitests/Try.xcodeproj -scheme Try -destination "id=$U" -derivedDataPath "$RUNNER_TEMP/uidd" -resultBundlePath "$RUNNER_TEMP/$N.xcresult" ${ONLY[@]+"${ONLY[@]}"} > "shots/$N/log.txt" 2>&1
kill -INT $V; wait $V 2>/dev/null
grep -E "^TRY.*(PASS|FAIL|SKIP|queue button|player )|Test Case.*(passed|failed)|error:" "shots/$N/log.txt" | grep -v "Attributes:"
xcrun xcresulttool export attachments --path "$RUNNER_TEMP/$N.xcresult" --output-path "shots/$N/pictures" > /dev/null
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i plyr || echo "no crash reports"
xcrun simctl spawn "$U" log show --last 15m --info --debug --style compact --predicate 'process == "swcd" OR subsystem == "com.apple.swc"' > "shots/$N/swcd.txt" 2>&1; grep -i plyr "shots/$N/swcd.txt" | tail -40
xcrun simctl spawn "$U" log show --last 15m --info --debug --style compact --predicate 'eventMessage CONTAINS "next track"' > "shots/$N/holds.txt" 2>&1; wc -l "shots/$N/holds.txt"; cut -c1-260 "shots/$N/holds.txt" | head -24
xcrun simctl shutdown "$U"

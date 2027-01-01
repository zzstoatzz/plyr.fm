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
xcodebuild test-without-building -project edit-track/uitests/Try.xcodeproj -scheme Try -destination "id=$U" -derivedDataPath "$RUNNER_TEMP/uidd" -resultBundlePath "$RUNNER_TEMP/$N.xcresult" ${ONLY[@]+"${ONLY[@]}"} > "shots/$N/log.txt" 2>&1
kill -INT $V; wait $V 2>/dev/null
grep -E "^TRY.*(PASS|FAIL|SKIP|queue button|player )|Test Case.*(passed|failed)|error:" "shots/$N/log.txt" | grep -v "Attributes:"
xcrun xcresulttool export attachments --path "$RUNNER_TEMP/$N.xcresult" --output-path "shots/$N/pictures" > /dev/null
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i plyr || echo "no crash reports"
D=$(xcrun simctl get_app_container "$U" fm.plyr data); cat "$D/Documents/asked.txt" | tee "shots/$N/asked.txt"
echo "CLIPBOARD $(xcrun simctl pbpaste "$U")" | tee "shots/$N/clipboard.txt"
xcrun simctl shutdown "$U"

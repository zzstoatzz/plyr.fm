#!/bin/bash
# drive.sh <name>: a fresh simulator, the site as built in $RUNNER_TEMP/<name>, every test, pictures and a film
set -uo pipefail
N=$1
S=; [ "$N" = live ] || { node hold-menu/serve.mjs "$RUNNER_TEMP/$N" & S=$!; }
U=$(xcrun simctl create "try-$N" "iPhone 17 Pro" "$(xcrun simctl list runtimes | grep -oE 'com.apple.CoreSimulator.SimRuntime.iOS-26-[0-9]+' | sort -V | tail -1)")
xcrun simctl boot "$U"; xcrun simctl bootstatus "$U" -b > /dev/null; xcrun simctl ui "$U" appearance dark
mkdir -p "shots/$N"
xcrun simctl openurl "$U" "${SITE}"/u/montoulieu.dev; sleep 25
xcodebuild test-without-building -project hold-menu/uitests/Try.xcodeproj -scheme Try -only-testing:Try/TryTests/test1Safari -destination "id=$U" -derivedDataPath "$RUNNER_TEMP/uidd" -resultBundlePath "$RUNNER_TEMP/$N.xcresult" > "shots/$N/log.txt" 2>&1
[ "$S" ] && kill $S
grep -E "^TRY|Test Case.*(passed|failed)" "shots/$N/log.txt"
xcrun xcresulttool export attachments --path "$RUNNER_TEMP/$N.xcresult" --output-path "shots/$N/pictures" > /dev/null
xcrun simctl shutdown "$U"

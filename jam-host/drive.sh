#!/bin/bash
# drive.sh <app>: a fresh simulator with the app, the servers it talks to, a browser beside it, and the script that uses both
set -uo pipefail
cd "$GITHUB_WORKSPACE"; mkdir -p shots
redis-server --port 6393 --requirepass jam-fixture-pass --save "" > shots/redis.log 2>&1 &
D="$RUNNER_TEMP/accounts"; mkdir -p "$D/data/blobs"
python3 jam-host/plc.py > shots/plc.log 2>&1 &
(cd "$D"; export ZDS_PLC_ROTATION_KEY=1111111111111111111111111111111111111111111111111111111111111111 ZDS_PERMISSIONED_DATA=true ZDS_CRAWLERS="" ZDS_MAIL_PROVIDER=outbox ZDS_ALLOW_PRIVATE_FETCH=true
 exec "$RUNNER_TEMP/bin/zds" --host 127.0.0.1 --jwt-secret x --port 5197 --db data/z.sqlite3 --blobstore-path data/blobs --public-url https://pds.fixture.test --server-did did:web:pds.fixture.test --handle-domains .test --plc-directory http://127.0.0.1:5296) > shots/zds.log 2>&1 &
sleep 4; curl -s localhost:5197/xrpc/com.atproto.server.describeServer; echo
date; U=$(xcrun simctl create "try" "iPhone 17 Pro" "$(xcrun simctl list runtimes | grep -oE 'com.apple.CoreSimulator.SimRuntime.iOS-26-[0-9]+' | sort -V | tail -1)")
xcrun simctl boot "$U"; xcrun simctl bootstatus "$U" -b > /dev/null
date; xcrun simctl install "$U" "$1"; sleep 20; date
xcrun simctl io "$U" recordVideo --codec h264 --force shots/film.mp4 > /dev/null 2>&1 & V=$!
BACKEND="$RUNNER_TEMP/bin/plyr-backend" DIST="$RUNNER_TEMP/web/apps/web/build" node jam-host/try.cjs "$RUNNER_TEMP/web" "$PWD/shots" "$U" > shots/try.log 2>&1 & T=$!
xcodebuild test-without-building -project jam-host/uitests/Try.xcodeproj -scheme Try -destination "id=$U" -derivedDataPath "$RUNNER_TEMP/uidd" -only-testing:Try/TryTests/test70Hands > shots/hands.log 2>&1 &
tail -n +1 -F shots/try.log 2>/dev/null | grep --line-buffered '^TRY' &
wait $T; kill -INT $V; sleep 2
grep -q "^TRY" shots/try.log || tail -20 shots/try.log; pkill -f "tail -n +1 -F" || true
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i plyr || echo "no crash reports"
(xcrun simctl shutdown "$U" & P=$!; (sleep 30; kill $P 2>/dev/null) & wait $P)
grep -q "ALL PASSED" shots/result.txt

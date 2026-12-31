#!/bin/bash
# js.sh <commit> <built.app> <new.app>: that commit's JavaScript in the built app, on this machine's own servers
set -euo pipefail
cd "$RUNNER_TEMP/plyr"; git checkout -qf "$1"; bun install --frozen-lockfile > /dev/null
node "$GITHUB_WORKSPACE/jam-host/stage.mjs"
cd apps/ios; O="$RUNNER_TEMP/js"; rm -rf "$O"; mkdir -p "$O"
CI=1 npx expo export:embed --platform ios --dev false --minify false --entry-file index.js --bundle-output "$O/main.jsbundle" --assets-dest "$O" --reset-cache | tail -2
H=$(find "$RUNNER_TEMP/plyr/node_modules" -path '*hermesc/osx-bin/hermesc' | head -1)
"$H" -emit-binary -O -out "$O/main.hbc" "$O/main.jsbundle" 2>/dev/null
rm -rf "$3"; cp -R "$2" "$3"; cp "$O/main.hbc" "$3/main.jsbundle"
P="$3/Info.plist"; /usr/libexec/PlistBuddy -c "Delete :NSAppTransportSecurity" "$P" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity dict" -c "Add :NSAppTransportSecurity:NSAllowsArbitraryLoads bool true" "$P"
/usr/libexec/PlistBuddy -c "Print :UIBackgroundModes" "$P"
codesign -f --preserve-metadata=entitlements,identifier -s - "$3"

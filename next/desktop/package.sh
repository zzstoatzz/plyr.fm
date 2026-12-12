#!/bin/bash
set -eu
cd "$(dirname "$0")"
cargo build --locked
app="target/plyr.fm.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp target/debug/plyr-desktop "$app/Contents/MacOS/"
bun build catalog.ts --target=bun --outfile="$app/Contents/Resources/catalog.js"
bun build queue.ts --target=bun --outfile="$app/Contents/Resources/queue.js"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>fm.plyr.desktop.preview</string>
<key>CFBundleName</key><string>plyr.fm</string>
<key>CFBundleExecutable</key><string>plyr-desktop</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$app"

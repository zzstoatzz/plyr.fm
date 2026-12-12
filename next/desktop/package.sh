#!/bin/bash
set -eu
cd "$(dirname "$0")"
cargo build --locked
app="target/plyr.fm.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp target/debug/plyr-desktop "$app/Contents/MacOS/"
bun build catalog.ts --target=bun --outfile="$app/Contents/Resources/catalog.js"
bun build queue.ts --target=bun --outfile="$app/Contents/Resources/queue.js"
bun build auth.ts --target=bun --outfile="$app/Contents/Resources/auth.js"
cp ../web/static/fonts/OFL.txt "$app/Contents/Resources/"
icons="target/plyr.iconset"
mkdir -p "$icons"
for size in 16 32 128 256 512; do
    sips -z "$size" "$size" ../web/static/icons/icon-512.png --out "$icons/icon_${size}x${size}.png" >/dev/null
    double=$((size * 2))
    sips -z "$double" "$double" ../web/static/icons/icon-512.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$app/Contents/Resources/plyr.icns"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>fm.plyr.desktop.preview</string>
<key>CFBundleName</key><string>plyr.fm Desktop</string>
<key>CFBundleIconFile</key><string>plyr.icns</string>
<key>CFBundleExecutable</key><string>plyr-desktop</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$app"

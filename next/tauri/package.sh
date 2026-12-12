#!/bin/bash
set -eu
cd "$(dirname "$0")"
cargo build --locked
app="target/plyr.fm Tauri.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp target/debug/plyr-tauri "$app/Contents/MacOS/"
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
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>fm.plyr.tauri.preview</string>
<key>CFBundleName</key><string>plyr.fm Tauri</string>
<key>CFBundleIconFile</key><string>plyr.icns</string>
<key>CFBundleExecutable</key><string>plyr-tauri</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"

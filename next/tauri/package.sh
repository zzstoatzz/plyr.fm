#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

identity=${PLYR_SIGNING_IDENTITY:-Developer ID Application:}
if [[ "$identity" != "Developer ID Application:"* ]]; then
    echo "Set PLYR_SIGNING_IDENTITY to a Developer ID Application identity." >&2
    exit 1
fi

if [[ $# -eq 0 ]]; then
    cargo build --locked
    binary=target/debug/plyr-tauri
elif [[ $# -eq 2 && "$1" == "--binary" ]]; then
    binary=$2
else
    echo "usage: ./package.sh [--binary path-to-trusted-build]" >&2
    exit 1
fi

name=$(plutil -extract productName raw tauri.conf.json)
id=$(plutil -extract identifier raw tauri.conf.json)
version=$(plutil -extract version raw tauri.conf.json)
app="target/$name.app"
mkdir -p target
stage=$(mktemp -d target/package.XXXXXX)
trap 'rm -rf "$stage"' EXIT
bundle="$stage/$name.app"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
install -m 755 "$binary" "$bundle/Contents/MacOS/$name"
icons="$stage/plyr.iconset"
mkdir -p "$icons"
for size in 16 32 128 256 512; do
    sips -z "$size" "$size" ../web/static/icons/icon-512.png --out "$icons/icon_${size}x${size}.png" >/dev/null
    double=$((size * 2))
    sips -z "$double" "$double" ../web/static/icons/icon-512.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$bundle/Contents/Resources/plyr.icns"
plist="$bundle/Contents/Info.plist"
plutil -create xml1 "$plist"
plutil -insert CFBundleIdentifier -string "$id" "$plist"
plutil -insert CFBundleName -string "$name" "$plist"
plutil -insert CFBundleDisplayName -string "$name" "$plist"
plutil -insert CFBundleIconFile -string plyr.icns "$plist"
plutil -insert CFBundleExecutable -string "$name" "$plist"
plutil -insert CFBundlePackageType -string APPL "$plist"
plutil -insert CFBundleVersion -string "$version" "$plist"
plutil -insert CFBundleShortVersionString -string "$version" "$plist"
plutil -insert NSHighResolutionCapable -bool YES "$plist"

codesign --force --timestamp --options runtime --sign "$identity" "$bundle"
codesign --verify --deep --strict "$bundle"
if [[ -e "$app" ]]; then
    ./check-upgrade.sh "$app" "$bundle"
    mv "$app" "$stage/previous.app"
fi
mv "$bundle" "$app"

#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
id=$(plutil -extract identifier raw tauri.conf.json)
for app in "$1" "$2"; do
    codesign --verify --strict --deep -R="identifier \"$id\" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" "$app"
done
requirement=$(codesign -d -r- "$1" 2>&1 | sed -n 's/^designated => //p')
test -n "$requirement"
codesign --verify --strict -R="$requirement" "$2"

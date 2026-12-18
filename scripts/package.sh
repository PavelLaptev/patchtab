#!/usr/bin/env bash
# Builds the zip to upload to the Chrome Web Store: dist/patchtab-<version>.zip.
# Only the extension's own files go in; the website (site/), the README and the
# dev tools (dev-reload.js, dev-record.js, and their script tags in newtab.html)
# stay out.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(python3 -c 'import json; print(json.load(open("manifest.json"))["version"])')
build=dist/build
zip="dist/patchtab-$version.zip"

rm -rf "$build" "$zip"
mkdir -p "$build"
cp -R manifest.json background.js frame.js panel-sw.js redirect.js \
  newtab.html newtab.css newtab.js mesh.js \
  settings.js settings.css options.html options.css options.js \
  icons widgets "$build/"

# No hot reload or recording mode in the store build.
perl -i -ne 'print unless /dev-(reload|record)\.js/' "$build/newtab.html"
find "$build" -name .DS_Store -delete

(cd "$build" && zip -qrX "../$(basename "$zip")" .)
rm -rf "$build"
echo "Built $zip ($(du -h "$zip" | cut -f1 | tr -d ' '))"

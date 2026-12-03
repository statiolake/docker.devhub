#!/bin/sh
# Packs the extension into FILE (default: devhub-extension.tgz): its
# manifest and its built parts (dist/, from the esbuild-only bundle,
# scripts/devhub-bundle.sh: no @devhub/api, no token). DevHub pins the
# release's asset by its sha256.
set -eu
cd "$(dirname "$0")/.."
file=$(cd "$(dirname "${1:-devhub-extension.tgz}")" && pwd)/$(basename "${1:-devhub-extension.tgz}")
test -f manifest.json || { echo "devhub-extension: no manifest.json" >&2; exit 1; }
scripts/devhub-bundle.sh
for part in machine ui; do
  test -f "dist/$part.js" || { echo "devhub-extension: dist/$part.js was not built" >&2; exit 1; }
done
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp manifest.json "$stage/"
cp -R dist "$stage/dist"
# A reproducible archive: fixed order, owner and times.
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -C "$stage" -cf - . | gzip -n > "$file"
echo "$file"

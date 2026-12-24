#!/bin/sh
# Build cusp-node for this machine and put it where Tauri's externalBin expects it:
# src-tauri/binaries/cusp-node-<rust target triple>.
set -eu
DESKTOP="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$DESKTOP/../.." && pwd)"
triple="$(rustc -vV | sed -n 's/^host: //p')"
[ -n "$triple" ] || { echo "rustc not found" >&2; exit 1; }
tmp="$(mktemp -d)"
sh "$ROOT/node/install/build-binaries.sh" --host --out "$tmp"
mkdir -p "$DESKTOP/src-tauri/binaries"
mv "$tmp/cusp-node" "$DESKTOP/src-tauri/binaries/cusp-node-$triple"
rm -rf "$tmp"
echo "sidecar: src-tauri/binaries/cusp-node-$triple"

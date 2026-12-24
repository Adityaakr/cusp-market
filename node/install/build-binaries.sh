#!/bin/sh
# Build `cusp-node` as single-file executables with `bun build --compile` (no Node.js needed on the provider's
# machine), plus SHA256SUMS in the format install.sh checks.
#
#   sh node/install/build-binaries.sh                  # all targets into node/install/dist
#   sh node/install/build-binaries.sh --host --out DIR # this machine's target only, as DIR/cusp-node
#   sh node/install/build-binaries.sh --target linux-x64 --out DIR   # one target (cross-compiled), as DIR/cusp-node
#
# Needs bun >= 1.3 and node/ dependencies installed (npm ci --prefix sdk && npm ci --prefix node).
# Artefacts are built locally only; publishing them (GitHub Releases, a CDN) waits for the owner's word.
set -eu

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ENTRY="$ROOT/node/install/src/entry.ts"
OUT="$ROOT/node/install/dist"
HOST=0
TARGET=""
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST=1 ;;
    --target) TARGET="$2"; shift ;;
    --out) OUT="$2"; shift ;;
    *) echo "usage: build-binaries.sh [--host | --target OS-ARCH] [--out DIR]" >&2; exit 2 ;;
  esac
  shift
done

command -v bun >/dev/null 2>&1 || { echo "bun is required (https://bun.sh)" >&2; exit 1; }
[ -f "$ENTRY" ] || { echo "missing $ENTRY" >&2; exit 1; }
# The version `cusp-node version` reports (node/src/version.ts), so `cusp-node update` compares like with like.
VERSION="$(sed -n 's/^export const NODE_VERSION = "\(.*\)";$/\1/p' "$ROOT/node/src/version.ts")"
[ -n "$VERSION" ] || VERSION=0.0.0
COMMIT="${CUSP_COMMIT:-$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)}"
mkdir -p "$OUT"

# The outfile's base name becomes argv[1] inside the binary (/$bunfs/root/<name>). node/src/cli.ts starts itself
# when argv[1] ends with "cusp-node", and entry.ts already calls it, so never compile to a file named plain
# "cusp-node": build under a suffixed name and rename.
build() { # build BUN_TARGET OUTFILE
  bun build "$ENTRY" --compile --minify --target="$1" --outfile "$2" >/dev/null
  rm -f "$(dirname "$2")"/*.js.map
  echo "built $2 ($1)"
}

# x64 builds use bun's baseline runtime: the default one needs AVX2 and dumps core without it (older servers,
# some VMs, QEMU, Rosetta). cusp-node waits on the network and the engine, so the faster runtime buys nothing.
bun_target() { # bun_target OS-ARCH
  case "$1" in
    *-x64) echo "bun-$1-baseline" ;;
    *) echo "bun-$1" ;;
  esac
}

if [ "$HOST" = 1 ] || [ -n "$TARGET" ]; then
  case "$TARGET" in
    "") t=bun ;;
    darwin-arm64 | darwin-x64 | linux-x64 | linux-arm64) t="$(bun_target "$TARGET")" ;;
    *) echo "unknown target $TARGET (darwin-arm64, darwin-x64, linux-x64, linux-arm64)" >&2; exit 2 ;;
  esac
  build "$t" "$OUT/cusp-node-host"
  mv "$OUT/cusp-node-host" "$OUT/cusp-node"
  exit 0
fi

for t in darwin-arm64 darwin-x64 linux-x64 linux-arm64; do
  build "$(bun_target "$t")" "$OUT/cusp-node-$t"
done

(
  cd "$OUT"
  printf '%s %s\n' "$VERSION" "$COMMIT" >VERSION
  if command -v sha256sum >/dev/null 2>&1; then sha256sum cusp-node-* VERSION >SHA256SUMS
  else shasum -a 256 cusp-node-* VERSION >SHA256SUMS
  fi
)
echo "wrote $OUT/SHA256SUMS (version $VERSION, commit $COMMIT)"

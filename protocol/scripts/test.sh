#!/usr/bin/env bash
# Program tests: LiteSVM, in Rust, against the built .so. No validator needed.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"
if [ ! -f "$here/target/deploy/cusp.so" ]; then
  echo "target/deploy/cusp.so missing: run protocol/scripts/build.sh first" >&2
  exit 1
fi
(cd "$here" && cargo test --release -p cusp -- --nocapture)

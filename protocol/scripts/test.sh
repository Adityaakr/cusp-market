#!/usr/bin/env bash
# Program tests: LiteSVM, in Rust, against the built .so. No validator needed.
# Rebuilds the program first when the .so is missing or older than the program source.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"
so="$here/target/deploy/cusp.so"
if [ ! -f "$so" ] || [ -n "$(find "$here/programs/cusp/src" "$here/programs/cusp/Cargo.toml" -newer "$so" -print -quit)" ]; then
  "$here/scripts/build.sh"
fi
(cd "$here" && cargo test --release -p cusp -- --nocapture)

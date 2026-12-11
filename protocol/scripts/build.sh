#!/usr/bin/env bash
# Build the CUSP program and copy its IDL and TypeScript types into the SDK.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.avm/bin:$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
# anchor build creates target/deploy/cusp-keypair.json when it is missing; keep it equal to the committed local key.
mkdir -p "$here/target/deploy"
cp "$here/keys/cusp-program-keypair.json" "$here/target/deploy/cusp-keypair.json"
(cd "$here" && anchor build)
sdk="$here/../sdk/src/idl"
mkdir -p "$sdk"
cp "$here/target/idl/cusp.json" "$sdk/cusp.json"
cp "$here/target/types/cusp.ts" "$sdk/cusp.ts"
echo "built $(solana-keygen pubkey "$here/keys/cusp-program-keypair.json"), IDL synced to sdk/src/idl"

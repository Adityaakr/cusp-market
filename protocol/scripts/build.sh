#!/usr/bin/env bash
# Build the CUSP program.
#
#   protocol/scripts/build.sh            # devnet/localnet build: target/deploy/cusp.so, IDL and types synced into
#                                        # sdk/src/program/idl
#   protocol/scripts/build.sh --mainnet  # release build with the `mainnet` feature: mainnet program id, settlement
#                                        # mint pinned to mainnet USDC. Writes target/mainnet/cusp.so and its sha256.
#
# --mainnet refuses to run while the mainnet program id in lib.rs is still the placeholder, or while its security.txt
# still says UNSET (set both in the key ceremony, docs/mainnet-readiness.md); CUSP_ALLOW_PLACEHOLDER_ID=1 builds
# anyway, to check that the feature compiles.
# For the artifact you actually deploy, prefer a verifiable build (anchor build --verifiable) so anyone can reproduce
# its hash. This script never deploys anything.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.avm/bin:$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
PLACEHOLDER="11111111111111111111111111111111"

mainnet=0
for a in "$@"; do
  case "$a" in
    --mainnet) mainnet=1 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done

# anchor build creates target/deploy/cusp-keypair.json when it is missing. Keep it equal to the devnet program key
# when you hold it (it is not in the repository; see keys/README.md). The build itself only needs declare_id!.
mkdir -p "$here/target/deploy"
if [ -f "$here/keys/cusp-program-keypair.json" ]; then
  cp "$here/keys/cusp-program-keypair.json" "$here/target/deploy/cusp-keypair.json"
fi
local_id="$(sed -n 's/^cusp = "\([1-9A-HJ-NP-Za-km-z]*\)"$/\1/p' "$here/Anchor.toml" | head -n1)"

if [ "$mainnet" = 1 ]; then
  lib="$here/programs/cusp/src/lib.rs"
  id="$(awk '/^#\[cfg\(feature = "mainnet"\)\]/{f=1} f && /declare_id!/{gsub(/.*declare_id!\("|"\).*/,""); print; exit}' "$lib")"
  [ -n "$id" ] || { echo "could not find the mainnet declare_id! in $lib" >&2; exit 1; }
  if [ "$id" = "$PLACEHOLDER" ] && [ "${CUSP_ALLOW_PLACEHOLDER_ID:-0}" != "1" ]; then
    echo "the mainnet program id in $lib is still the placeholder; run the key ceremony first (docs/mainnet-readiness.md)" >&2
    exit 1
  fi
  # security.txt (P-11) must name a real contact before a mainnet build.
  if grep -q '^ *"UNSET' "$lib" && [ "${CUSP_ALLOW_PLACEHOLDER_ID:-0}" != "1" ]; then
    echo "security.txt in $lib still says UNSET; fill in its contacts in the key ceremony first (docs/mainnet-readiness.md)" >&2
    exit 1
  fi
  (cd "$here" && anchor build --no-idl -- --features mainnet)
  mkdir -p "$here/target/mainnet"
  mv "$here/target/deploy/cusp.so" "$here/target/mainnet/cusp.so"
  # The localnet artifact is gone now, so the next test or e2e run rebuilds it.
  (cd "$here/target/mainnet" && shasum -a 256 cusp.so | tee cusp.so.sha256)
  echo "built mainnet artifact for program id $id: target/mainnet/cusp.so (nothing deployed)"
  exit 0
fi

(cd "$here" && anchor build)
sdk="$here/../sdk/src/program/idl"
mkdir -p "$sdk"
cp "$here/target/idl/cusp.json" "$sdk/cusp.json"
cp "$here/target/types/cusp.ts" "$sdk/cusp.ts"
echo "built $local_id, IDL synced to sdk/src/program/idl"

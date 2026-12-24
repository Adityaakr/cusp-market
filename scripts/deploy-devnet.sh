#!/usr/bin/env bash
# Deploy CUSP program v2 to Solana devnet and initialize its config. Idempotent: each step checks the chain first and
# does nothing when it is already done, so rerunning is safe.
#
#   CUSP_DEPLOYER_KEYPAIR=/path/to/deployer.json scripts/deploy-devnet.sh            # deploy if missing, init if missing
#   CUSP_DEPLOYER_KEYPAIR=... scripts/deploy-devnet.sh --upgrade                      # also upgrade when the build differs
#   scripts/deploy-devnet.sh --check                                                  # report state, change nothing
#
# Environment:
#   CUSP_DEPLOYER_KEYPAIR  fee payer and upgrade authority (required unless --check)
#   CUSP_PROGRAM_KEYPAIR   program keypair (default protocol/keys/cusp-program-keypair.json); must match declare_id!
#   CUSP_RPC_URL           devnet RPC (default https://api.devnet.solana.com)
#   CUSP_USDC_MINT         settlement mint (default: CUSP's devnet test USDC); a config holding another mint is
#                          switched with set_usdc_mint while nothing uses it yet
#   CUSP_ADMIN             config admin (default: the deployer)
#   CUSP_OPERATOR, CUSP_ATTESTORS (comma-separated, up to 3), CUSP_CLAIM_VERIFIER, CUSP_PAUSER
#                          role public keys for init_config (default: the deployer for each, set later with set_role)
#
# The script refuses any cluster whose genesis hash is not devnet's. It never touches mainnet.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.avm/bin:$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"

DEVNET_GENESIS="EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
# Settlement mint: CUSP's devnet test USDC (minted by the CUSP owner key, so staking needs no captcha faucet). Circle's
# devnet USDC is 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU; mainnet uses Circle's USDC. API leg 2 uses the same mint.
usdc_mint="${CUSP_USDC_MINT:-2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum}"
rpc="${CUSP_RPC_URL:-https://api.devnet.solana.com}"
program_kp="${CUSP_PROGRAM_KEYPAIR:-$root/protocol/keys/cusp-program-keypair.json}"
so="$root/protocol/target/deploy/cusp.so"

upgrade=0
check=0
for a in "$@"; do
  case "$a" in
    --upgrade) upgrade=1 ;;
    --check) check=1 ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done

genesis="$(curl -fsS "$rpc" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' | sed -n 's/.*"result":"\([1-9A-HJ-NP-Za-km-z]*\)".*/\1/p')"
[ "$genesis" = "$DEVNET_GENESIS" ] || { echo "refusing: $rpc is not devnet (genesis ${genesis:-unknown})" >&2; exit 1; }

program_id="$(sed -n 's/^declare_id!("\([1-9A-HJ-NP-Za-km-z]*\)");$/\1/p' "$root/protocol/programs/cusp/src/lib.rs" | head -n1)"
echo "program id  $program_id"

if [ "$check" = 0 ]; then
  [ -n "${CUSP_DEPLOYER_KEYPAIR:-}" ] && [ -f "$CUSP_DEPLOYER_KEYPAIR" ] || { echo "set CUSP_DEPLOYER_KEYPAIR to the deployer keypair file" >&2; exit 2; }
  deployer="$(solana-keygen pubkey "$CUSP_DEPLOYER_KEYPAIR")"
  echo "deployer    $deployer ($(solana -u "$rpc" balance "$deployer"))"
fi

[ -f "$so" ] || "$root/protocol/scripts/build.sh"
local_hash="$(shasum -a 256 "$so" | cut -d' ' -f1)"
size="$(wc -c < "$so" | tr -d ' ')"
echo "build       $size bytes, sha256 $local_hash"

# Existence straight from the RPC: `solana program show` needs a default signer and fails without one.
rpc_call() { curl -fsS "$rpc" -H 'content-type: application/json' -d "$1"; }
deployed=0
if rpc_call '{"jsonrpc":"2.0","id":1,"method":"getAccountInfo","params":["'"$program_id"'",{"encoding":"base64"}]}' | grep -q '"executable":true'; then
  deployed=1
fi

if [ "$deployed" = 1 ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  # `program dump` returns the program padded to its max length; compare the build's length of it.
  # Read-only, but the CLI insists on a signer: a throwaway one.
  solana-keygen new --no-bip39-passphrase --silent --force -o "$tmp/ro.json" >/dev/null
  solana -u "$rpc" -k "$tmp/ro.json" program dump "$program_id" "$tmp/chain.so" >/dev/null
  chain_hash="$(head -c "$size" "$tmp/chain.so" | shasum -a 256 | cut -d' ' -f1)"
  if [ "$chain_hash" = "$local_hash" ]; then
    echo "deploy      already deployed, matches this build"
  elif [ "$upgrade" = 1 ] && [ "$check" = 0 ]; then
    chain_len="$(wc -c < "$tmp/chain.so" | tr -d ' ')"
    if [ "$size" -gt "$chain_len" ]; then
      # The loader extends by at least 10240 bytes at a time (ExtendProgram refuses smaller requests).
      grow="$((size - chain_len))"
      [ "$grow" -ge 10240 ] || grow=10240
      solana -u "$rpc" -k "$CUSP_DEPLOYER_KEYPAIR" program extend "$program_id" "$grow"
    fi
    solana -u "$rpc" -k "$CUSP_DEPLOYER_KEYPAIR" program deploy "$so" --program-id "$program_id" --upgrade-authority "$CUSP_DEPLOYER_KEYPAIR"
    echo "deploy      upgraded"
  else
    echo "deploy      deployed program differs from this build (rerun with --upgrade to replace it)"
  fi
elif [ "$check" = 1 ]; then
  echo "deploy      not deployed"
else
  [ -f "$program_kp" ] || { echo "program keypair $program_kp not found (protocol/keys/README.md)" >&2; exit 2; }
  [ "$(solana-keygen pubkey "$program_kp")" = "$program_id" ] || { echo "$program_kp is not the keypair of $program_id" >&2; exit 1; }
  # --max-len equal to the build: rent is paid per byte; `solana program extend` grows it for a larger upgrade.
  solana -u "$rpc" -k "$CUSP_DEPLOYER_KEYPAIR" program deploy "$so" \
    --program-id "$program_kp" --upgrade-authority "$CUSP_DEPLOYER_KEYPAIR" --max-len "$size"
  echo "deploy      deployed"
fi

if [ "$check" = 1 ]; then
  ( cd "$root/sdk" && npx tsx src/program/cli.ts status --rpc "$rpc" )
  exit 0
fi

# init_config, once. The admin, roles and devnet parameters (docs/spec.md section 8) come from the environment.
( cd "$root/sdk" && npx tsx src/program/cli.ts init-config \
    --rpc "$rpc" --payer "$CUSP_DEPLOYER_KEYPAIR" --usdc-mint "$usdc_mint" \
    --admin "${CUSP_ADMIN:-$deployer}" --operator "${CUSP_OPERATOR:-$deployer}" \
    --attestors "${CUSP_ATTESTORS:-$deployer}" --claim-verifier "${CUSP_CLAIM_VERIFIER:-$deployer}" \
    --pauser "${CUSP_PAUSER:-$deployer}" )

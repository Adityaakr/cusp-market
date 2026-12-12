#!/usr/bin/env bash
# Deploy the CUSP program and hand its upgrade authority to governance (a Squads multisig vault in production).
#
#   scripts/deploy.sh program --keypair DEPLOYER.json [--url URL] [--program-keypair KP.json] [--so cusp.so]
#   scripts/deploy.sh set-upgrade-authority --authority CURRENT.json --new-authority PUBKEY [--url URL] [--program-id ID]
#   scripts/deploy.sh show [--url URL] [--program-id ID]
#
# Launch order (docs/mainnet-readiness.md): deploy with a hot deployer key, initialize the config with that same key
# (init_config only accepts the program's upgrade authority, so nobody can front-run it), then hand the upgrade
# authority to the multisig. The new authority does not sign, because a Squads vault cannot.
#
# The cluster defaults to the local validator (http://127.0.0.1:$CUSP_RPC_PORT, 18899). Any other URL is refused
# unless CUSP_ALLOW_PUBLIC_CLUSTER=1 is set, and the localnet program id (protocol/Anchor.toml) is never accepted off
# localhost: whoever holds its keypair could take that address on a public cluster. `program` also checks that the
# binary was built for the program id it is deployed to, and never sends a localnet build to a public cluster. Every
# command passes its URL and keypair explicitly and never changes your Solana CLI config.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"

# The localnet program keypair is not in the repository (protocol/keys/README.md); its id is in Anchor.toml.
LOCAL_PROGRAM_KEY="$ROOT/protocol/keys/cusp-program-keypair.json"
LOCAL_PROGRAM_ID="$(sed -n 's/^cusp = "\([1-9A-HJ-NP-Za-km-z]*\)"$/\1/p' "$ROOT/protocol/Anchor.toml" | head -n1)"
URL="http://127.0.0.1:${CUSP_RPC_PORT:-18899}"
KEYPAIR=""
PROGRAM_KEY="$LOCAL_PROGRAM_KEY"
PROGRAM_ID=""
SO="$ROOT/protocol/target/deploy/cusp.so"
AUTHORITY=""
NEW_AUTHORITY=""

die() { echo "deploy.sh: $*" >&2; exit 2; }

cmd="${1:-}"
[ -n "$cmd" ] || { sed -n '2,6p' "$0"; exit 2; }
shift
while [ $# -gt 0 ]; do
  case "$1" in
    --url) URL="$2"; shift 2 ;;
    --keypair) KEYPAIR="$2"; shift 2 ;;
    --program-keypair) PROGRAM_KEY="$2"; shift 2 ;;
    --program-id) PROGRAM_ID="$2"; shift 2 ;;
    --so) SO="$2"; shift 2 ;;
    --authority) AUTHORITY="$2"; shift 2 ;;
    --new-authority) NEW_AUTHORITY="$2"; shift 2 ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

is_local() { [[ "$URL" =~ ^https?://(127\.0\.0\.1|localhost)(:[0-9]+)?(/.*)?$ ]]; }

if ! is_local; then
  [ "${CUSP_ALLOW_PUBLIC_CLUSTER:-0}" = "1" ] || die "refusing $URL: only the local validator is allowed. A public cluster needs CUSP_ALLOW_PUBLIC_CLUSTER=1 and the launch checklist in docs/mainnet-readiness.md."
fi

[ -n "$LOCAL_PROGRAM_ID" ] || die "could not read the localnet program id from protocol/Anchor.toml"
local_program_id() { echo "$LOCAL_PROGRAM_ID"; }
if [ -z "$PROGRAM_ID" ]; then
  if [ -f "$PROGRAM_KEY" ]; then PROGRAM_ID="$(solana-keygen pubkey "$PROGRAM_KEY")"
  elif [ "$PROGRAM_KEY" = "$LOCAL_PROGRAM_KEY" ]; then PROGRAM_ID="$LOCAL_PROGRAM_ID"
  else die "no program keypair at $PROGRAM_KEY"
  fi
fi

# `solana program show` wants a signer even to read; give it one explicitly so the CLI config is never consulted.
if [ -n "$KEYPAIR" ]; then READ_KEY="$KEYPAIR"
elif [ -n "$AUTHORITY" ]; then READ_KEY="$AUTHORITY"
else
  READ_DIR="$(mktemp -d "${TMPDIR:-/tmp}/cusp-deploy.XXXXXX")"
  trap 'rm -rf "$READ_DIR"' EXIT
  solana-keygen new --no-bip39-passphrase --silent --force --outfile "$READ_DIR/reader.json" >/dev/null
  READ_KEY="$READ_DIR/reader.json"
fi

# Whether a program binary embeds a program id's 32 bytes, as declare_id! does.
so_has_id() {
  node -e '
    const [so, id] = process.argv.slice(1);
    const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let n = 0n;
    for (const c of id) { const i = A.indexOf(c); if (i < 0) process.exit(2); n = n * 58n + BigInt(i); }
    const key = Buffer.alloc(32);
    for (let i = 31; i >= 0 && n > 0n; i--) { key[i] = Number(n % 256n); n /= 256n; }
    process.exit(require("fs").readFileSync(so).includes(key) ? 0 : 1);
  ' "$1" "$2"
}

show_authority() {
  local out
  out="$(solana program show "$PROGRAM_ID" --url "$URL" --keypair "$READ_KEY" --output json)" || return 1
  printf '%s\n' "$out" | sed -n 's/.*"authority": *"\([^"]*\)".*/\1/p' | head -n1
}

case "$cmd" in
  program)
    [ -n "$KEYPAIR" ] || die "--keypair (the deployer, which becomes the initial upgrade authority) is required"
    [ -f "$SO" ] || die "no program at $SO; run protocol/scripts/build.sh"
    [ -f "$PROGRAM_KEY" ] || die "no program keypair at $PROGRAM_KEY; deploying needs the keypair of the program id (protocol/keys/README.md)"
    if ! is_local && [ "$PROGRAM_ID" = "$(local_program_id)" ]; then
      die "refusing to deploy the localnet program id $PROGRAM_ID to $URL; generate a fresh program keypair (key ceremony)"
    fi
    # The binary must be built for this program id (declare_id!), and a public cluster never gets a localnet build.
    so_has_id "$SO" "$PROGRAM_ID" || die "$SO was not built for program id $PROGRAM_ID; set declare_id! (protocol/scripts/build.sh --mainnet for mainnet) and rebuild"
    if ! is_local && so_has_id "$SO" "$(local_program_id)"; then
      die "$SO is a localnet build (it declares the localnet program id); build the release with protocol/scripts/build.sh --mainnet"
    fi
    solana program deploy "$SO" \
      --program-id "$PROGRAM_KEY" \
      --url "$URL" --keypair "$KEYPAIR" --upgrade-authority "$KEYPAIR" --commitment confirmed
    authority="$(show_authority)" || die "deployed, but could not read the program back from $URL"
    echo "deployed $PROGRAM_ID to $URL; upgrade authority $authority"
    ;;
  set-upgrade-authority)
    [ -n "$AUTHORITY" ] || die "--authority (the current upgrade authority keypair) is required"
    [ -n "$NEW_AUTHORITY" ] || die "--new-authority (the multisig vault address) is required"
    solana program set-upgrade-authority "$PROGRAM_ID" \
      --url "$URL" --keypair "$AUTHORITY" --upgrade-authority "$AUTHORITY" \
      --new-upgrade-authority "$NEW_AUTHORITY" --skip-new-upgrade-authority-signer-check --commitment confirmed
    now="$(show_authority)" || die "could not read the program back from $URL"
    [ "$now" = "$NEW_AUTHORITY" ] || die "upgrade authority is $now, expected $NEW_AUTHORITY"
    echo "upgrade authority of $PROGRAM_ID is now $now"
    ;;
  show)
    solana program show "$PROGRAM_ID" --url "$URL" --keypair "$READ_KEY"
    ;;
  *) die "unknown command: $cmd (program, set-upgrade-authority or show)" ;;
esac

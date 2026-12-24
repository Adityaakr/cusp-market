#!/usr/bin/env bash
# CUSP's agent distribution, end to end against a real gateway (api/):
#   1. the offline suite (agents/test/agents.test.ts);
#   2. agents/test/live.test.ts: the buyer, the MCP server over stdio, the Solana Agent Kit plugin with a fresh wallet
#      that signs in for starter credits, and the pay.sh house buyer, each paying for an answer whose receipt and
#      countersignature must check out.
#
#   scripts/agents-e2e.sh            # local: starts api/'s dev stack (wrangler dev, two stub nodes, a test key)
#   scripts/agents-e2e.sh --devnet   # the public devnet gateway; a throwaway wallet signs in for a key
#
# Environment: CUSP_API_URL and CUSP_API_KEY use that gateway and key instead (no dev stack, no sign-in).
# CUSP_MODEL picks the model. CUSP_RUN_DIR keeps logs and the throwaway wallet (default a temp dir).
# CUSP_EVIDENCE_OUT writes the run's request ids as JSON. Nothing here sends a Solana transaction.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_DIR="${CUSP_RUN_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/cusp-agents.XXXXXX")}"
DEVNET_URL="https://cusp-api.08quant.workers.dev"
MODE=local
case "${1:-}" in -h|--help) sed -n '2,15p' "$0"; exit 0 ;; --devnet) MODE=devnet ;; "") ;; *) echo "unknown argument: $1" >&2; exit 2 ;; esac
say() { printf '\n==> %s\n' "$*"; }
mkdir -p "$RUN_DIR"
STACK_PID=""
cleanup() { [ -n "$STACK_PID" ] && kill "$STACK_PID" 2>/dev/null && wait "$STACK_PID" 2>/dev/null; true; }
trap cleanup EXIT

for d in sdk agents; do [ -d "$ROOT/$d/node_modules" ] || npm ci --prefix "$ROOT/$d" --no-audit --no-fund --loglevel=error; done

say "offline suite"
( cd "$ROOT/agents" && npm test )

if [ -n "${CUSP_API_URL:-}" ] && [ -n "${CUSP_API_KEY:-}" ]; then
  say "using $CUSP_API_URL with the given key"
elif [ "$MODE" = devnet ]; then
  export CUSP_API_URL="$DEVNET_URL"
  say "signing in to $CUSP_API_URL with a throwaway wallet"
  KEYLINE="$(cd "$ROOT/sdk" && CUSP_WALLET="$RUN_DIR/wallet.json" CUSP_API_URL="$CUSP_API_URL" npx tsx examples/signin.ts)"
  export CUSP_API_KEY="${KEYLINE#CUSP_API_KEY=}"
else
  [ -d "$ROOT/api/node_modules" ] || npm ci --prefix "$ROOT/api" --no-audit --no-fund --loglevel=error
  PORT="${CUSP_PORT:-8787}"
  export CUSP_API_URL="http://127.0.0.1:$PORT"
  say "starting api/ dev stack on $CUSP_API_URL (log: $RUN_DIR/dev-stack.log)"
  rm -f "$ROOT/api/.wrangler/dev-stack/api-key.txt"
  ( cd "$ROOT/api" && CUSP_PORT="$PORT" exec npm run dev:stack ) >"$RUN_DIR/dev-stack.log" 2>&1 &
  STACK_PID=$!
  for _ in $(seq 1 180); do
    [ -s "$ROOT/api/.wrangler/dev-stack/api-key.txt" ] && grep -q "dev stack is up" "$RUN_DIR/dev-stack.log" && break
    kill -0 "$STACK_PID" 2>/dev/null || { tail -40 "$RUN_DIR/dev-stack.log" >&2; echo "dev stack exited" >&2; exit 1; }
    sleep 1
  done
  [ -s "$ROOT/api/.wrangler/dev-stack/api-key.txt" ] || { tail -40 "$RUN_DIR/dev-stack.log" >&2; echo "dev stack did not come up" >&2; exit 1; }
  export CUSP_API_KEY="$(tr -d '\n' < "$ROOT/api/.wrangler/dev-stack/api-key.txt")"
fi

say "live suite against $CUSP_API_URL"
OUT="$RUN_DIR/live.tap"
( cd "$ROOT/agents" && CUSP_EVIDENCE=1 npx tsx --test test/live.test.ts ) | tee "$OUT"
grep -q '^# fail 0' "$OUT" && ! grep -q '^# skipped [1-9]' "$OUT" || { echo "live suite failed or skipped" >&2; exit 1; }
if [ -n "${CUSP_EVIDENCE_OUT:-}" ]; then sed -n 's/^# CUSP_EVIDENCE //p' "$OUT" > "$CUSP_EVIDENCE_OUT"; fi
say "agents e2e green against $CUSP_API_URL"

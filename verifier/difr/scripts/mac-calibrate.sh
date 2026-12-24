#!/usr/bin/env bash
# Token-DiFR calibration for a GGUF build on one machine (the Mac / llama.cpp class), one model process at a time:
# each deployment is served by llama-server, answers its requests and is stopped; then the reference (the pinned GGUF
# on llama.cpp, full logits) scores them all and the calibration is fitted, held out and tried on the challengers.
#
#   verifier/difr/scripts/mac-calibrate.sh OUT_DIR MANIFEST_ROOT N PINNED.gguf [NAME=CHALLENGER.gguf ...]
#
#   N               honest requests (half fit mu and tau^2, half are held out)
#   TEMPS=0,0.7     request temperatures (default 0); llama.cpp's sampler is not reproduced, so scoring is seedless
#   CHALLENGER_N=40 requests per challenger; MAX_TOKENS=128; QUANT=int4; GPU_CLASS=apple-m5
#   TOKENIZER_ROOT  a catalogued manifest whose pinned tokenizer and template render prompts (default MANIFEST_ROOT;
#                   a GGUF build resolves to its base model by itself)
#
# Items already collected in OUT_DIR (NAME.items.json) are reused, so challengers can be added to a finished run.
# Refuses to start while any other model process runs (llama-server, ollama, mlx, a DiFR reference), and stops every
# process it started on exit, error, interrupt or timeout.
#
#   MODEL_SLOT_LOCK=FILE  a machine-wide slot lock: taken atomically (noclobber) before the first model starts, the run
#                         refused if it is held, deleted when the run ends; MODEL_SLOT_LOG=FILE gets a release line
#   MAX_MINUTES=60        the whole run is stopped after this long
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
verifier="$(cd "$here/.." && pwd)"
out="$1" root="$2" n="$3" pinned="$4"
shift 4
mkdir -p "$out"
temps="${TEMPS:-0}" challenger_n="${CHALLENGER_N:-40}" max_tokens="${MAX_TOKENS:-128}"
tokenizer_root="${TOKENIZER_ROOT:-$root}" quant="${QUANT:-int4}" gpu="${GPU_CLASS:-apple-m5}"
port="${PORT:-18090}" rport="${REFERENCE_PORT:-18765}"
engine_version="$(llama-server --version 2>&1 | sed -n 's/.*build \([0-9]*\).*/b\1/p' | head -1)"

max_minutes="${MAX_MINUTES:-60}" lock="${MODEL_SLOT_LOCK:-}" lane="${LANE:-cusp-verifier}"

pid="" locked="" watchdog="" outcome="aborted"
stop() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    pid=""
  fi
}
release() {
  stop
  [ -n "$watchdog" ] && kill "$watchdog" 2>/dev/null || true
  if [ -n "$locked" ]; then
    rm -f "$lock"
    locked=""
    [ -n "${MODEL_SLOT_LOG:-}" ] && echo "- $(date +%s) $lane released; $(basename "$pinned") llama.cpp $engine_version (Mac llama.cpp class) Token-DiFR calibration: $outcome; evidence $out" >>"$MODEL_SLOT_LOG"
  fi
  return 0
}
trap release EXIT
trap 'release; exit 130' INT TERM

if [ -n "$lock" ]; then
  if ! (set -o noclobber; echo "$lane $$ $(date +%s) $(basename "$pinned") llama.cpp-$engine_version $max_minutes" >"$lock") 2>/dev/null; then
    echo "model slot held: $(cat "$lock" 2>/dev/null)" >&2
    exit 2
  fi
  locked=1
fi
(sleep $((max_minutes * 60)) && echo "run exceeded $max_minutes min; stopping" >&2 && kill -TERM $$) &
watchdog=$!

guard() {
  # Match process names (and python running the reference), not command lines that merely mention them.
  if pgrep -lx "llama-server|ollama|llama-cli" >&2 || pgrep -lf "^[^ ]*python[0-9.]* .*(mlx_lm|cusp_difr\.server)" >&2; then
    echo "another model process is running (above); refusing to start a second one" >&2
    exit 2
  fi
}

wait_up() {
  for _ in $(seq 1 240); do
    curl -sf "$1" >/dev/null 2>&1 && return 0
    kill -0 "$pid" 2>/dev/null || { echo "model process exited; see $2" >&2; exit 1; }
    sleep 1
  done
  echo "timed out waiting for $1" >&2
  exit 1
}

collect() { # file name n
  if [ -s "$out/$2.items.json" ]; then
    echo "reusing $out/$2.items.json"
    return 0
  fi
  guard
  llama-server -m "$1" --port "$port" --jinja --reasoning-format none -c 4096 -np 1 -ngl 99 >"$out/$2.server.log" 2>&1 &
  pid=$!
  wait_up "http://127.0.0.1:$port/health" "$out/$2.server.log"
  (cd "$verifier" && npx tsx src/cli.ts difr-collect --deployment "http://127.0.0.1:$port@$2" --manifest "$tokenizer_root" --n "$3" \
    --temperatures "$temps" --seedless --max-tokens "$max_tokens" --out "$out/$2.items.json")
  stop
}

started=$(date +%s)
collect "$pinned" honest "$n"
challengers=()
for c in "$@"; do
  collect "${c#*=}" "${c%%=*}" "$challenger_n"
  challengers+=(--challenger "${c%%=*}=items:$out/${c%%=*}.items.json")
done

guard
(cd "$here" && exec uv run --python 3.12 --extra llamacpp python -m cusp_difr.server --engine llamacpp --model "$pinned" --manifest-root "$root" --port "$rport") >"$out/reference.log" 2>&1 &
pid=$!
wait_up "http://127.0.0.1:$rport/health" "$out/reference.log"
(cd "$verifier" && npx tsx src/cli.ts difr-calibrate --scorer "http://127.0.0.1:$rport" --manifest "$root" --quantization "$quant" \
  --engine llama.cpp --engine-version "$engine_version" --gpu-class "$gpu" --honest-items "$out/honest.items.json" \
  ${challengers[@]+"${challengers[@]}"} --db "$out/verifier.sqlite" --out "$out/calibration.json") | tee "$out/summary.txt"
stop
outcome="$(grep -E '^(calibrated|challenger)' "$out/summary.txt" | tr '\n' ';' | sed 's/;$//')"
echo "done in $(($(date +%s) - started))s; no model process left: $(pgrep -lx llama-server || pgrep -lf '^[^ ]*python[0-9.]* .*cusp_difr\.server' || echo none)" | tee -a "$out/summary.txt"

#!/bin/sh
# Lint and render the Helm chart in containers, and check the result against the Kubernetes API schemas.
set -eu
chart="$(CDPATH='' cd -- "$(dirname -- "$0")/../helm/cusp-gpu-node" && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/cusp-helm.XXXXXX")"
helm() { docker run --rm -v "$chart:/chart:ro" alpine/helm:3.19.0 "$@"; }
version="$(sed -n 's/^export const NODE_VERSION = "\(.*\)";$/\1/p' "$chart/../../../src/version.ts")"
wallet=4Nd1mYQZ8kq2mYw3rB3cVf5S1hN7t9pXzLrE6uJdCgAa
base="--set providerWallet=$wallet"

# shellcheck disable=SC2086 # $base is a list of flags
{
  helm lint --strict /chart $base
  helm template nodes /chart $base >"$out/default.yaml"
  helm template nodes /chart $base --set metrics.podMonitor.enabled=true --set metrics.dashboard.enabled=true --set metrics.alerts.enabled=true \
    --set autoscaling.enabled=true --set persistence.enabled=false --set huggingFaceTokenSecret=hf >"$out/full.yaml"
  helm template nodes /chart $base --set model=google/gemma-4-26b-a4b-it --set gpu=l40s --set gpusPerReplica=2 --set maxModelLen=32768 --set capacity=16 >"$out/split.yaml"
}

refuse() { # refuse <expected message> <flags...>
  want="$1"; shift
  if said="$(helm template nodes /chart "$@" 2>&1)"; then echo "FAIL: accepted: $*"; exit 1; fi
  case "$said" in *"$want"*) echo "refused as it should be: $want" ;; *) echo "FAIL: $said"; exit 1 ;; esac
}
# shellcheck disable=SC2086
{
  refuse "set providerWallet" --set replicaCount=1
  refuse "set image.repository" $base --set image.repository=
  refuse "does not fit on one l4" $base --set model=google/gemma-4-26b-a4b-it --set gpu=l4
  refuse "has no pinned vLLM build" $base --set model=nope/nope
}

has() { grep -qF -- "$2" "$out/$1.yaml" || { echo "FAIL: $1.yaml lacks: $2"; exit 1; }; }
# shellcheck disable=SC2016 # Kubernetes expands $(POD_NAME), not this shell
has default 'subPathExpr: $(POD_NAME).json'
has default "image: ghcr.io/adityaakr/cusp-node:$version-cuda"
has default 'nvidia.com/gpu: 1'
has default 'terminationGracePeriodSeconds: 90'
has full 'url: "https://api.cusp.fi/v1/capacity/qwen/qwen3-8b"'
has full 'grafana_dashboard: "1"'
has full 'alert: CuspNodeDisconnected'
has split 'nvidia.com/gpu: 2'
has split 'sizeLimit: 16Gi'

cat "$out"/*.yaml | docker run --rm -i ghcr.io/yannh/kubeconform:v0.7.0 -strict -summary -ignore-missing-schemas -kubernetes-version 1.34.0 -
echo "helm: all checks passed (rendered files in $out)"

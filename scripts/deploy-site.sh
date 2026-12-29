#!/usr/bin/env bash
# Build the site and app with the production gateway URL, check the Worker fits the free plan, deploy it to the
# `cusp-app` Worker (wrangler.jsonc), then check the live pages answer. See docs/deploy.md.
#
#   scripts/deploy-site.sh            # build + deploy
#   scripts/deploy-site.sh --dry-run  # build + size check only
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

export NEXT_PUBLIC_CUSP_API_URL="${NEXT_PUBLIC_CUSP_API_URL:-https://api.cusp.fi}"
SITE_URL="${CUSP_SITE_URL:-https://cusp.fi}"
# Absolute OpenGraph, sitemap and robots URLs (lib/site.ts).
export NEXT_PUBLIC_SITE_URL="$SITE_URL"
FREE_LIMIT_KIB=3072
# Version skew (Next's deploymentId): every deploy gets its own id, so a tab still running the previous build does a
# full reload on its next navigation instead of fetching data and chunks that belong to another build.
export NEXT_DEPLOYMENT_ID="${NEXT_DEPLOYMENT_ID:-$(git rev-parse --short HEAD 2>/dev/null || echo local)-$(date +%s)}"
# Workers static assets serve only the deployed version's files, so the previous builds' hashed chunks would vanish at
# once and break open tabs until they reload. Their names are content hashes, so carrying the last few builds' files
# forward never changes a current file. The store is per machine, shared by every checkout that deploys from it.
ASSET_STORE="${CUSP_SITE_ASSET_STORE:-$HOME/.cache/cusp-site/next-static}"
KEEP_BUILDS=3

echo "gateway: $NEXT_PUBLIC_CUSP_API_URL, deployment $NEXT_DEPLOYMENT_ID"
node scripts/sync-install.mjs
npx opennextjs-cloudflare build

static=".open-next/assets/_next/static"
mkdir -p "$ASSET_STORE"
# This build's own files first (before older ones are merged in), then the newest earlier builds, never overwriting.
earlier="$(ls -1t "$ASSET_STORE" 2>/dev/null | head -n "$KEEP_BUILDS" || true)"
mkdir -p "$ASSET_STORE/$NEXT_DEPLOYMENT_ID" && cp -R "$static/." "$ASSET_STORE/$NEXT_DEPLOYMENT_ID/"
for b in $earlier; do cp -Rn "$ASSET_STORE/$b/." "$static/" 2>/dev/null || true; done
echo "kept the hashed assets of $(printf '%s\n' $earlier | grep -c . || true) earlier build(s)"
# Prune the store to the builds a deploy can still carry forward.
ls -1t "$ASSET_STORE" | tail -n +"$((KEEP_BUILDS + 2))" | while read -r old; do rm -rf "${ASSET_STORE:?}/${old:?}"; done

out="$(mktemp -d)"
size_line="$(npx wrangler deploy --dry-run --outdir "$out" 2>&1 | grep -i 'total upload' || true)"
echo "${size_line:-could not read the bundle size}"
gzip_kib="$(printf '%s' "$size_line" | sed -n 's/.*gzip: \([0-9.]*\) KiB.*/\1/p')"
if [ -n "$gzip_kib" ] && [ "${gzip_kib%.*}" -ge "$FREE_LIMIT_KIB" ]; then
  echo "worker is ${gzip_kib} KiB gzipped, over the free plan's ${FREE_LIMIT_KIB} KiB" >&2
  exit 1
fi
[ "${1:-}" = "--dry-run" ] && exit 0

npx opennextjs-cloudflare deploy

for path in / /app /docs /stats /status /install.sh; do
  code="$(curl -s -o /dev/null -w '%{http_code}' "$SITE_URL$path")"
  echo "$code $SITE_URL$path"
done
# The old hostname: pages move to cusp.fi with a 301, the installer is still served.
for path in /docs /install.sh; do
  echo "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "https://cusp-app.08quant.workers.dev$path") https://cusp-app.08quant.workers.dev$path"
done

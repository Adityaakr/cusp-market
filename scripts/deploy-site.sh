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

echo "gateway: $NEXT_PUBLIC_CUSP_API_URL"
node scripts/sync-install.mjs
npx opennextjs-cloudflare build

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

for path in / /app /docs /status /install.sh; do
  code="$(curl -s -o /dev/null -w '%{http_code}' "$SITE_URL$path")"
  echo "$code $SITE_URL$path"
done
# The old hostname: pages move to cusp.fi with a 301, the installer is still served.
for path in /docs /install.sh; do
  echo "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "https://cusp-app.08quant.workers.dev$path") https://cusp-app.08quant.workers.dev$path"
done

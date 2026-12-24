#!/bin/sh
# Sign a release directory's SHA256SUMS with the Ed25519 release key, writing SHA256SUMS.sig (base64 of the raw
# 64-byte signature). install.sh and `cusp-node update` check it against the public key they carry.
#
#   sh node/install/sign-release.sh node/install/dist /path/outside/the/repo/release-key.pem
#
# Make a key once with `openssl genpkey -algorithm ed25519 -out release-key.pem` and keep it offline, never in this
# repository; publish its public half (`openssl pkey -in release-key.pem -pubout`) as BUILTIN_RELEASE_PUBKEY in
# install.sh and node/install/src/update.ts. Needs OpenSSL 3 or later (Ed25519 with -rawin).
set -eu
DIR="${1:?usage: sign-release.sh DIR KEY.pem}"
KEY="${2:?usage: sign-release.sh DIR KEY.pem}"
[ -f "$DIR/SHA256SUMS" ] || { echo "no $DIR/SHA256SUMS (run build-binaries.sh first)" >&2; exit 1; }
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
openssl pkeyutl -sign -inkey "$KEY" -rawin -in "$DIR/SHA256SUMS" -out "$tmp"
openssl base64 -A -in "$tmp" >"$DIR/SHA256SUMS.sig"
echo >>"$DIR/SHA256SUMS.sig"
openssl pkey -in "$KEY" -pubout -out "$tmp"
openssl pkeyutl -verify -pubin -inkey "$tmp" -rawin -in "$DIR/SHA256SUMS" -sigfile "$(openssl base64 -d -A -in "$DIR/SHA256SUMS.sig" -out "$tmp.sig" && echo "$tmp.sig")" >/dev/null
rm -f "$tmp.sig"
echo "signed $DIR/SHA256SUMS -> SHA256SUMS.sig"

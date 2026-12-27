#!/bin/sh
# CUSP provider node installer: zero to a connected node in one command.
#
#   curl -fsSL https://cusp.fi/install.sh | sh
#   curl -fsSL https://cusp.fi/install.sh | sh -s -- --yes --api https://api.example
#
# Arguments after `sh -s --` go to `cusp-node quickstart` (see `cusp-node quickstart --help`).
#
# It installs into your home directory only (no sudo, nothing system-wide):
#   ~/.cusp/bin/cusp-node      the node (a single-file binary, or a launcher for the Node.js build)
#   ~/.cusp/runtime/node       Node.js 22, only when the Node.js build is used and no Node >= 22 is present
#   ~/.cusp/src                the source checkout, only for the source method
# then runs `cusp-node quickstart`, which may offer to install Ollama (that step asks before it runs).
#
# Environment:
#   CUSP_INSTALL_METHOD  binary | source | auto (default auto: the signed binary; on Android in Termux only source
#                        works, with Termux's own Node.js; source is not signed, so it
#                        is used only when you ask for it)
#   CUSP_DOWNLOAD_BASE   where binaries live; files are cusp-node-<os>-<arch> and SHA256SUMS
#   CUSP_VERSION         release tag under the download base (default: latest)
#   CUSP_REPO            source repository (default https://github.com/Adityaakr/cusp-market)
#   CUSP_REF             source ref for the source method (default main)
#   CUSP_ROOT            install root (default ~/.cusp)
#   CUSP_NO_QUICKSTART   set to 1 to install only
#   CUSP_NO_MODIFY_PATH  set to 1 to leave shell startup files alone
#   CUSP_RELEASE_PUBKEY  PEM of the Ed25519 key that signs SHA256SUMS (default: the built-in release key)
#   CUSP_ALLOW_UNVERIFIED  set to 1 to install a binary although this machine cannot check its signature (it has
#                        neither openssl 3 nor perl); a signature that does not match is always refused
#
# Devnet only: CUSP runs on Solana devnet with test USDC. Nothing here touches mainnet or real money.

set -eu

CUSP_REPO="${CUSP_REPO:-https://github.com/Adityaakr/cusp-market}"
CUSP_REF="${CUSP_REF:-main}"
CUSP_VERSION="${CUSP_VERSION:-latest}"
CUSP_ROOT="${CUSP_ROOT:-$HOME/.cusp}"
CUSP_INSTALL_METHOD="${CUSP_INSTALL_METHOD:-auto}"
NODE_MAJOR=22
BIN_DIR="$CUSP_ROOT/bin"

if [ "$CUSP_VERSION" = latest ]; then
  CUSP_DOWNLOAD_BASE="${CUSP_DOWNLOAD_BASE:-$CUSP_REPO/releases/latest/download}"
else
  CUSP_DOWNLOAD_BASE="${CUSP_DOWNLOAD_BASE:-$CUSP_REPO/releases/download/$CUSP_VERSION}"
fi

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  B="$(printf '\033[1m')"; G="$(printf '\033[32m')"; Y="$(printf '\033[33m')"; R="$(printf '\033[31m')"; N="$(printf '\033[0m')"
else
  B=""; G=""; Y=""; R=""; N=""
fi
say() { printf '%s\n' "$*"; }
step() { printf '\n%s==> %s%s\n' "$B" "$*" "$N"; }
ok() { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*" >&2; }
die() { printf '%serror:%s %s\n' "$R" "$N" "$*" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

# ---------- platform ----------

detect_platform() {
  os="$(uname -s)"
  arch="$(uname -m)"
  WSL=0
  TERMUX=0
  # Termux on an Android phone: a Linux userland with its own libc, so the glibc builds of Node.js and cusp-node do
  # not run there. It installs from source with Termux's own Node.js.
  if [ -n "${TERMUX_VERSION:-}" ] || [ "$(uname -o 2>/dev/null || true)" = Android ]; then TERMUX=1; fi
  case "${PREFIX:-}" in *com.termux*) TERMUX=1 ;; esac
  case "$os" in
    Darwin) OS=darwin ;;
    Linux)
      OS=linux
      if grep -qi microsoft /proc/version 2>/dev/null; then WSL=1; fi
      ;;
    MINGW* | MSYS* | CYGWIN*)
      die "native Windows shells are not supported. Install WSL (in PowerShell: wsl --install), open Ubuntu, and run this command there." ;;
    *) die "unsupported OS: $os (CUSP nodes run on macOS, Linux and Windows through WSL)" ;;
  esac
  case "$arch" in
    x86_64 | amd64) ARCH=x64 ;;
    arm64 | aarch64) ARCH=arm64 ;;
    *) die "unsupported CPU architecture: $arch (x86_64 and arm64 are supported)" ;;
  esac
  if [ "$OS" = darwin ] && [ "$ARCH" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    ARCH=arm64 # a Rosetta shell on Apple silicon: install the native build
  fi
}

# ---------- downloads ----------

fetch() { # fetch URL DEST: HTTPS only, except from this machine (tests, a local mirror)
  proto='=https'
  case "$1" in
    https://*) ;;
    http://127.0.0.1:* | http://localhost:*) proto='=https,http' ;;
    *) die "refusing to download over an insecure connection: $1" ;;
  esac
  if has curl; then
    curl -fsSL --proto "$proto" --proto-redir "$proto" --retry 3 --connect-timeout 15 -o "$2" "$1"
  elif has wget; then
    wget -q -O "$2" "$1"
  else
    die "need curl or wget"
  fi
}

sha256_of() {
  if has sha256sum; then sha256sum "$1" | cut -d' ' -f1
  elif has shasum; then shasum -a 256 "$1" | cut -d' ' -f1
  else die "need sha256sum or shasum to check downloads"
  fi
}

# The Ed25519 public key that signs releases' SHA256SUMS (SHA256SUMS.sig, base64); every download is checked against
# it. node/install/src/update.ts carries the same key.
BUILTIN_RELEASE_PUBKEY="-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAI+tKRv42UttI1le1r0clCDIGKYc/BajXfytrb2OK/Hg=
-----END PUBLIC KEY-----"

# Ed25519 verification (RFC 8032) with the perl every macOS ships, for systems whose openssl cannot do it: Apple's
# LibreSSL has no Ed25519. It handles public data only. Exit 0: valid, 1: not valid, anything else: could not check.
# shellcheck disable=SC2016  # perl's variables, not the shell's
PERL_ED25519='
use strict; use warnings; use Math::BigInt; use Digest::SHA qw(sha512); use MIME::Base64;
sub slurp { open(my $f, "<", $_[0]) or exit 3; binmode $f; local $/; my $d = <$f>; $d }
sub n { Math::BigInt->new($_[0]) }
sub leint { Math::BigInt->from_hex("0x" . unpack("H*", scalar reverse $_[0])) }
my $p = n(2)->bpow(255)->bsub(19);
my $L = n(2)->bpow(252)->badd(n("27742317777372353535851937790883648493"));
my $d = n(-121665)->bmul(n(121666)->bmodinv($p))->bmod($p);
my $i = n(2)->bmodpow($p->copy->bsub(1)->brsft(2), $p);
sub fmul { $_[0]->copy->bmul($_[1])->bmod($p) }
sub point { my $y = leint($_[0]); my $sign = $y->copy->brsft(255); $y->bsub(n(2)->bpow(255)) if $sign->is_one;
  return if $y >= $p; my $y2 = fmul($y, $y);
  my $x2 = fmul($y2->copy->bsub(1), fmul($d, $y2)->badd(1)->bmodinv($p));
  my $x = $x2->copy->bmodpow($p->copy->badd(3)->brsft(3), $p);
  $x = fmul($x, $i) if fmul($x, $x) != $x2; return if fmul($x, $x) != $x2;
  return if $x->is_zero && $sign->is_one;
  $x = $p->copy->bsub($x) if $x->is_odd != $sign->is_one; [$x, $y, n(1), fmul($x, $y)] }
sub add { my ($P, $Q) = @_;
  my $A = fmul($P->[1]->copy->bsub($P->[0]), $Q->[1]->copy->bsub($Q->[0]));
  my $B = fmul($P->[1]->copy->badd($P->[0]), $Q->[1]->copy->badd($Q->[0]));
  my $C = fmul(fmul($P->[3], $Q->[3]), $d->copy->bmul(2)); my $D = fmul($P->[2], $Q->[2])->bmul(2);
  my ($E, $F, $G, $H) = ($B->copy->bsub($A), $D->copy->bsub($C), $D->copy->badd($C), $B->copy->badd($A));
  [fmul($E, $F), fmul($G, $H), fmul($F, $G), fmul($E, $H)] }
sub mul { my ($k, $P) = @_; my $R = [n(0), n(1), n(1), n(0)];
  for my $b (split //, substr($k->as_bin, 2)) { $R = add($R, $R); $R = add($R, $P) if $b } $R }
my ($pem, $sig, $msg) = map { slurp($_) } @ARGV;
$pem =~ s/-----[^-]*-----//g; my $der = decode_base64($pem); $sig = decode_base64($sig);
exit 3 unless length($der) == 44 && substr($der, 0, 12) eq pack("H*", "302a300506032b6570032100");
exit 1 unless length($sig) == 64;
my $pk = substr($der, 12); my ($r, $s) = (substr($sig, 0, 32), leint(substr($sig, 32)));
exit 1 if $s >= $L; my ($A, $R) = (point($pk), point($r)); exit 1 unless $A && $R;
my $h = leint(sha512($r . $pk . $msg))->bmod($L);
my $G = point(pack("H*", "58" . "66" x 31)); my ($X, $Y) = (mul($s, $G), add($R, mul($h, $A)));
exit((fmul($X->[0], $Y->[2]) == fmul($Y->[0], $X->[2]) && fmul($X->[1], $Y->[2]) == fmul($Y->[1], $X->[2])) ? 0 : 1);
'

verify_signature() { # verify_signature SUMSFILE: SHA256SUMS must carry a valid signature by the release key
  dir="$(dirname "$1")"
  fetch "$CUSP_DOWNLOAD_BASE/SHA256SUMS.sig" "$dir/SHA256SUMS.sig" 2>/dev/null || die "the release has no SHA256SUMS.sig; refusing an unsigned release"
  printf '%s\n' "${CUSP_RELEASE_PUBKEY:-$BUILTIN_RELEASE_PUBKEY}" >"$dir/release-key.pem"
  # -rawin arrived in OpenSSL 3; older ones and LibreSSL cannot check a plain Ed25519 signature.
  if has openssl && openssl pkeyutl -help 2>&1 | grep -q rawin && openssl pkey -pubin -in "$dir/release-key.pem" -noout 2>/dev/null; then
    openssl base64 -d -A -in "$dir/SHA256SUMS.sig" -out "$dir/SHA256SUMS.sig.bin" 2>/dev/null || die "SHA256SUMS.sig is not base64"
    openssl pkeyutl -verify -pubin -inkey "$dir/release-key.pem" -rawin -in "$1" -sigfile "$dir/SHA256SUMS.sig.bin" >/dev/null 2>&1 ||
      die "SHA256SUMS signature does not match the release key; refusing the download"
    SIGNED=" and signature"
    return 0
  fi
  if has perl; then
    rc=0
    perl -e "$PERL_ED25519" "$dir/release-key.pem" "$dir/SHA256SUMS.sig" "$1" 2>/dev/null || rc=$?
    case "$rc" in
      0) SIGNED=" and signature"; return 0 ;;
      1) die "SHA256SUMS signature does not match the release key; refusing the download" ;;
    esac
  fi
  [ "${CUSP_ALLOW_UNVERIFIED:-0}" = 1 ] ||
    die "cannot check the release signature here: install openssl 3 or perl and run this again (CUSP_ALLOW_UNVERIFIED=1 skips the check)"
  warn "the release signature was NOT checked (CUSP_ALLOW_UNVERIFIED=1); only HTTPS and SHA-256 protect this download"
}

verify_sum() { # verify_sum FILE NAME SUMSFILE
  want="$(grep " \*\{0,1\}$2\$" "$3" | head -n1 | cut -d' ' -f1)"
  [ -n "$want" ] || die "no checksum for $2 in SHA256SUMS"
  got="$(sha256_of "$1")"
  [ "$want" = "$got" ] || die "checksum mismatch for $2 (want $want, got $got)"
}

# ---------- binary method ----------

install_binary() {
  name="cusp-node-$OS-$ARCH"
  tmp="$(mktemp -d)"
  if ! fetch "$CUSP_DOWNLOAD_BASE/SHA256SUMS" "$tmp/SHA256SUMS" 2>/dev/null; then
    rm -rf "$tmp"
    return 1
  fi
  if ! fetch "$CUSP_DOWNLOAD_BASE/$name" "$tmp/$name" 2>/dev/null; then
    rm -rf "$tmp"
    return 1
  fi
  SIGNED=""
  verify_signature "$tmp/SHA256SUMS"
  verify_sum "$tmp/$name" "$name" "$tmp/SHA256SUMS"
  mkdir -p "$BIN_DIR"
  mv "$tmp/$name" "$BIN_DIR/cusp-node"
  chmod 755 "$BIN_DIR/cusp-node"
  rm -rf "$tmp"
  if [ "$OS" = darwin ]; then xattr -d com.apple.quarantine "$BIN_DIR/cusp-node" 2>/dev/null || true; fi
  ok "installed the $name binary from $CUSP_DOWNLOAD_BASE (checksum${SIGNED} verified)"
}

# ---------- Node.js runtime for the source method ----------

node_ok() { # node_ok PATH_TO_NODE
  [ -x "$1" ] || has "$1" || return 1
  v="$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  [ "$v" -ge "$NODE_MAJOR" ] 2>/dev/null
}

ensure_node() {
  if [ "$TERMUX" = 1 ] && ! { has node && node_ok node; }; then
    die "Termux needs its own Node.js $NODE_MAJOR or newer: run pkg install nodejs-lts, then this installer again"
  fi
  if has node && node_ok node; then
    NODE="$(command -v node)"
    NPM="$(command -v npm || true)"
    [ -n "$NPM" ] || die "node is installed but npm is missing; install npm or remove node so the installer can fetch its own"
    ok "using Node.js $("$NODE" -v) at $NODE"
    return
  fi
  rt="$CUSP_ROOT/runtime/node"
  if node_ok "$rt/bin/node"; then
    NODE="$rt/bin/node"; NPM="$rt/bin/npm"
    ok "using Node.js $("$NODE" -v) from $rt"
    return
  fi
  say "  Node.js $NODE_MAJOR or newer not found; installing it into $rt (no sudo)"
  case "$OS" in darwin) nos=darwin ;; linux) nos=linux ;; esac
  dist="https://nodejs.org/dist/latest-v$NODE_MAJOR.x"
  tmp="$(mktemp -d)"
  fetch "$dist/SHASUMS256.txt" "$tmp/SHASUMS256.txt"
  file="$(grep -o "node-v$NODE_MAJOR\.[0-9.]*-$nos-$ARCH\.tar\.gz" "$tmp/SHASUMS256.txt" | head -n1)"
  [ -n "$file" ] || die "no Node.js $NODE_MAJOR build for $nos-$ARCH at $dist"
  fetch "$dist/$file" "$tmp/$file"
  verify_sum "$tmp/$file" "$file" "$tmp/SHASUMS256.txt"
  rm -rf "$rt"
  mkdir -p "$rt"
  tar -xzf "$tmp/$file" -C "$rt" --strip-components=1
  rm -rf "$tmp"
  NODE="$rt/bin/node"; NPM="$rt/bin/npm"
  ok "installed Node.js $("$NODE" -v) (checksum verified)"
}

# ---------- source method ----------

install_source() {
  ensure_node
  src="$CUSP_ROOT/src"
  tmp="$(mktemp -d)"
  url="$CUSP_REPO/archive/$CUSP_REF.tar.gz"
  say "  downloading $url"
  fetch "$url" "$tmp/src.tar.gz" || die "could not download $url"
  rm -rf "$src.new"
  mkdir -p "$src.new"
  tar -xzf "$tmp/src.tar.gz" -C "$src.new" --strip-components=1
  rm -rf "$tmp"
  [ -f "$src.new/node/package.json" ] || die "$CUSP_REF of $CUSP_REPO has no node/ package yet"
  rm -rf "$src"
  mv "$src.new" "$src"
  npmbin="$(dirname "$NPM")"
  say "  installing dependencies (sdk, node)"
  (cd "$src/sdk" && PATH="$npmbin:$PATH" "$NPM" ci --omit=dev --no-audit --no-fund --loglevel=error >/dev/null) || die "npm ci failed in $src/sdk"
  (cd "$src/node" && PATH="$npmbin:$PATH" "$NPM" ci --no-audit --no-fund --loglevel=error >/dev/null) || die "npm ci failed in $src/node"
  mkdir -p "$BIN_DIR"
  cat >"$BIN_DIR/cusp-node" <<EOF
#!/bin/sh
# cusp-node launcher written by the CUSP installer (source method, ref $CUSP_REF)
export CUSP_NODE_BIN="\$0"
exec "$NODE" "$src/node/install/bin/run.mjs" "\$@"
EOF
  chmod 755 "$BIN_DIR/cusp-node"
  ok "installed cusp-node from source ($CUSP_REF) into $src"
}

# ---------- PATH ----------

add_to_path() {
  case ":$PATH:" in *":$BIN_DIR:"*) return ;; esac
  if [ "${CUSP_NO_MODIFY_PATH:-0}" = 1 ]; then
    warn "add $BIN_DIR to your PATH to run cusp-node"
    return
  fi
  line="export PATH=\"$BIN_DIR:\$PATH\" # cusp-node"
  added=""
  for rc in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"; do
    case "$rc" in
      */.zshrc) [ "$(basename "${SHELL:-}")" = zsh ] || [ -f "$rc" ] || continue ;;
      */.bashrc) [ "$(basename "${SHELL:-}")" = bash ] || [ -f "$rc" ] || continue ;;
    esac
    if ! grep -q '# cusp-node$' "$rc" 2>/dev/null; then
      printf '\n%s\n' "$line" >>"$rc"
      added="$added $rc"
    fi
  done
  if [ -d "$HOME/.config/fish" ] && ! grep -q '# cusp-node$' "$HOME/.config/fish/config.fish" 2>/dev/null; then
    printf '\nfish_add_path %s # cusp-node\n' "$BIN_DIR" >>"$HOME/.config/fish/config.fish"
    added="$added ~/.config/fish/config.fish"
  fi
  [ -n "$added" ] && ok "added $BIN_DIR to PATH in$added (open a new terminal to pick it up)"
  return 0
}

# ---------- main ----------

main() {
  say "${B}CUSP provider node installer${N}"
  detect_platform
  where="$OS-$ARCH"
  [ "$WSL" = 1 ] && where="$where (WSL)"
  [ "$TERMUX" = 1 ] && where="android-$ARCH (Termux)"
  ok "platform: $where"
  if [ "$TERMUX" = 1 ]; then
    say "  a phone: it serves phone models only, one request at a time, and only while charging, on Wi-Fi and cool"
    say "  (the node checks through Termux:API: install the Termux:API app and run pkg install termux-api)"
    if [ "$CUSP_INSTALL_METHOD" != source ]; then
      die "there is no signed Android build yet. Install from source with Termux's Node.js: pkg install nodejs-lts git, then CUSP_INSTALL_METHOD=source and this installer again"
    fi
  fi
  has tar || die "need tar"
  case "$CUSP_DOWNLOAD_BASE" in
    https://* | http://127.0.0.1:* | http://localhost:*) ;;
    *) die "CUSP_DOWNLOAD_BASE must be an https:// address: $CUSP_DOWNLOAD_BASE" ;;
  esac
  mkdir -p "$CUSP_ROOT"

  step "Installing cusp-node"
  case "$CUSP_INSTALL_METHOD" in
    binary) install_binary || die "no $OS-$ARCH binary at $CUSP_DOWNLOAD_BASE" ;;
    source) install_source ;;
    auto)
      # Never falls back to source by itself: source is not signed, so whoever can hide a release could pick the code.
      install_binary || die "could not download a signed $OS-$ARCH release from $CUSP_DOWNLOAD_BASE. To build from unsigned source instead, set CUSP_INSTALL_METHOD=source"
      ;;
    *) die "CUSP_INSTALL_METHOD must be binary, source or auto" ;;
  esac
  ver="$("$BIN_DIR/cusp-node" version 2>/dev/null | head -n1)" || die "$BIN_DIR/cusp-node does not run; see the output above"
  ok "cusp-node $ver"
  add_to_path

  if [ "${CUSP_NO_QUICKSTART:-0}" = 1 ]; then
    say ""
    say "Installed. Run ${B}cusp-node quickstart${N} to set up and start your node."
    return 0
  fi
  step "Running cusp-node quickstart"
  # Under `curl | sh` stdin is this script, so the guided setup reads answers from the terminal.
  if (exec </dev/tty) 2>/dev/null; then
    exec "$BIN_DIR/cusp-node" quickstart "$@" </dev/tty
  fi
  say "  no terminal: taking every default (--yes)"
  exec "$BIN_DIR/cusp-node" quickstart --yes "$@"
}

main "$@"

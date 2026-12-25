#!/usr/bin/env bash
# Rewrites node.pin (beside this script) for a Node.js release: its version
# and the SHA-256 of each platform's tarball install.sh downloads, from
# nodejs.org's SHASUMS256.txt over https. When gpg is here with the Node.js
# release keys (https://github.com/nodejs/node#release-keys), the file's
# signature (SHASUMS256.txt.sig) is checked too; without them it says so.
#
#   api/scripts/install/bump-node-pin.sh [vX.Y.Z]
#
# Default: the newest release of the major engines.node asks for
# (api/package.json). Review the diff, then commit node.pin.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PIN="$DIR/node.pin"
PACKAGE="$DIR/../../package.json"
PLATFORMS=(darwin-arm64 darwin-x64 linux-arm64 linux-x64)
get() { curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 --max-time 60 "$@"; }

major="$(sed -n 's/.*"node": *">= *\([0-9]*\).*/\1/p' "$PACKAGE" | head -n 1)"
[ -n "$major" ] || { echo "讀不到 $PACKAGE 的 engines.node" >&2; exit 1; }
version="${1:-}"
if [ -z "$version" ]; then
  version="$(get https://nodejs.org/dist/index.json | grep -oE "\"version\":\"v$major\\.[0-9]+\\.[0-9]+\"" | head -n 1 | cut -d '"' -f 4)"
fi
[[ "$version" =~ ^v${major}\.[0-9]+\.[0-9]+$ ]] || { echo "版本要是 v${major}.x.y（engines.node 的大版本）：$version" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
get "https://nodejs.org/dist/$version/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
if command -v gpg >/dev/null 2>&1 && get "https://nodejs.org/dist/$version/SHASUMS256.txt.sig" -o "$tmp/SHASUMS256.txt.sig" \
  && gpg --verify "$tmp/SHASUMS256.txt.sig" "$tmp/SHASUMS256.txt" 2>/dev/null; then
  echo "✓ SHASUMS256.txt 的簽章用 Node.js 的發布金鑰驗過"
else
  echo "! 沒有驗 SHASUMS256.txt 的簽章（沒有 gpg 或沒有 Node.js 的發布金鑰）：只靠 https" >&2
fi

lines=()
for platform in "${PLATFORMS[@]}"; do
  sum="$(awk -v f="node-$version-$platform.tar.gz" '$2 == f { print $1 }' "$tmp/SHASUMS256.txt")"
  [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || { echo "SHASUMS256.txt 沒有 node-$version-$platform.tar.gz" >&2; exit 1; }
  lines+=("NODE_PIN_SHA256_${platform//-/_}=$sum")
done
{
  sed -n '1,/^NODE_PIN_VERSION=/p' "$PIN" | sed '$d'
  printf 'NODE_PIN_VERSION=%s\n' "$version"
  printf "# One per nodejs.org platform (platform_node_os, the CPU), '-' written as '_'.\n"
  printf '%s\n' "${lines[@]}"
} >"$tmp/node.pin"
mv "$tmp/node.pin" "$PIN"
echo "node.pin：$version"

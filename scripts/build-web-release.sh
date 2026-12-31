#!/usr/bin/env bash
# Builds the web frontend on its own, as a tarball for a `web-*` release of this fork.
#
# Usage: scripts/build-web-release.sh <T3 Code version> <output directory>
set -euo pipefail

version=${1:?T3 Code version, such as 0.1.18}
out=$(realpath -m "${2:?output directory}")
cd "$(dirname "$0")/.."

# Release tags still hold the previous version; upstream's release build sets it too.
manifests=(apps/server apps/desktop apps/web packages/contracts)
backup=$(mktemp -d)
restore() {
  for dir in "${manifests[@]}"; do cp "$backup/${dir//\//_}" "$dir/package.json"; done
  rm -r "$backup"
}
for dir in "${manifests[@]}"; do cp "$dir/package.json" "$backup/${dir//\//_}"; done
trap restore EXIT
for dir in "${manifests[@]}"; do
  sed -i -E "0,/\"version\": \"[^\"]*\"/s//\"version\": \"$version\"/" "$dir/package.json"
done

# Public identifiers that upstream's release builds embed.
export T3CODE_RELAY_URL=https://relay.t3.codes
export T3CODE_CLERK_PUBLISHABLE_KEY=pk_live_Y2xlcmsudDMuY29kZXMk
export T3CODE_CLERK_JWT_TEMPLATE=t3-relay
export T3CODE_CLERK_CLI_OAUTH_CLIENT_ID=hzxSgY2cH10sDU2r
export T3CODE_WEB_SOURCEMAP=0
export NODE_OPTIONS=--max-old-space-size=8192

mkdir -p "$out"
(cd apps/web && ../../node_modules/.bin/vp build --outDir "$out/dist" --emptyOutDir)
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -cf - -C "$out/dist" . |
  gzip -9n >"$out/web.tar.gz"
echo "$out/web.tar.gz"

#!/usr/bin/env bash
# Downloads the pinned Uptime Kuma release into monitor-service/uptime-kuma. Touches nothing else.
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
KUMA_VERSION=2.5.13
KUMA_COMMIT=949f45d0deb5a2d16631e8b4cf1c3e0ac25a8b05
DIR="$APP/monitor-service/uptime-kuma"

if [ -f "$DIR/dist/index.html" ] && [ "$(git -C "$DIR" rev-parse HEAD)" = "$KUMA_COMMIT" ]; then
  echo "Uptime Kuma $KUMA_VERSION is already installed."
  exit 0
fi
rm -rf "$DIR.tmp"
git clone -q --depth 1 --branch "$KUMA_VERSION" https://github.com/louislam/uptime-kuma.git "$DIR.tmp"
[ "$(git -C "$DIR.tmp" rev-parse HEAD)" = "$KUMA_COMMIT" ] || { echo "The $KUMA_VERSION tag is not the tested commit; stopping." >&2; exit 1; }
(cd "$DIR.tmp" && npm ci --omit dev --no-audit --no-fund >/tmp/uptime-npm.log 2>&1 && npm run download-dist >>/tmp/uptime-npm.log 2>&1) || { tail -20 /tmp/uptime-npm.log >&2; exit 1; }
[ -f "$DIR.tmp/dist/index.html" ] || { echo "Uptime Kuma's web files were not downloaded." >&2; exit 1; }
rm -rf "$DIR"
mv "$DIR.tmp" "$DIR"
mkdir -p "$APP/monitor-service/data"
chmod 700 "$APP/monitor-service/data"
echo "Uptime Kuma $KUMA_VERSION installed."

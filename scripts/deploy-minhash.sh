#!/usr/bin/env bash
# Installs and starts the two similarity services (systemd). Restarts nothing else.
# Run as the application user; sudo is used for the unit files (set SUDO_PASSWORD for a non-interactive run).
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
RUN_AS="${RUN_AS:-$(id -un)}"
NODE_BIN="${NODE_BIN:-$(command -v node)}"
root() { if [ -n "${SUDO_PASSWORD:-}" ]; then printf '%s\n' "$SUDO_PASSWORD" | sudo -S -p '' "$@"; else sudo "$@"; fi; }

"$NODE_BIN" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' || { echo "Node 18+ is needed; set NODE_BIN." >&2; exit 1; }
bash "$APP/scripts/install-minhash.sh"

for name in seo-minhash seo-minhash-worker; do
  tmp="$(mktemp)"
  sed -e "s|@APP@|$APP|g" -e "s|@USER@|$RUN_AS|g" -e "s|@NODE@|$NODE_BIN|g" "$APP/minhash-service/systemd/$name.service" | tr -d '\r' > "$tmp"
  root install -m 644 "$tmp" "/etc/systemd/system/$name.service"
  rm -f "$tmp"
done
root systemctl daemon-reload
root systemctl enable seo-minhash.service seo-minhash-worker.service
root systemctl restart seo-minhash.service seo-minhash-worker.service
sleep 5
bash "$APP/scripts/verify-minhash.sh"

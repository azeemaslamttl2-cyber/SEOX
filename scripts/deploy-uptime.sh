#!/usr/bin/env bash
# Installs and starts Uptime Kuma and the monitoring sync worker (systemd), then connects them. Restarts nothing else.
# Run as the application user; set SUDO_PASSWORD for a non-interactive run.
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
RUN_AS="${RUN_AS:-$(id -un)}"
NODE_BIN="${NODE_BIN:-$(command -v node)}"
root() { if [ -n "${SUDO_PASSWORD:-}" ]; then printf '%s\n' "$SUDO_PASSWORD" | sudo -S -p '' "$@"; else sudo "$@"; fi; }

"$NODE_BIN" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' || { echo "Node 20+ is needed; set NODE_BIN." >&2; exit 1; }
PATH="$(dirname "$NODE_BIN"):$PATH" bash "$APP/scripts/install-uptime.sh"

for name in seo-uptime seo-monitor-worker; do
  tmp="$(mktemp)"
  sed -e "s|@APP@|$APP|g" -e "s|@USER@|$RUN_AS|g" -e "s|@NODE@|$NODE_BIN|g" "$APP/monitor-service/systemd/$name.service" | tr -d '\r' > "$tmp"
  root install -m 644 "$tmp" "/etc/systemd/system/$name.service"
  rm -f "$tmp"
done
root systemctl daemon-reload
root systemctl enable seo-uptime.service seo-monitor-worker.service
root systemctl restart seo-uptime.service
for _ in $(seq 1 90); do curl -s -m 5 -o /dev/null http://127.0.0.1:3001/ && break; sleep 2; done
(cd "$APP" && "$NODE_BIN" monitor-service/provision.js)
root systemctl restart seo-monitor-worker.service
sleep 3
bash "$APP/scripts/verify-uptime.sh"

#!/usr/bin/env bash
# Installs and starts the grammar service and its scan worker (systemd). Restarts nothing else.
# Run as the application user; set SUDO_PASSWORD for a non-interactive run.
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
RUN_AS="${RUN_AS:-$(id -un)}"
NODE_BIN="${NODE_BIN:-$(command -v node)}"
root() { if [ -n "${SUDO_PASSWORD:-}" ]; then printf '%s\n' "$SUDO_PASSWORD" | sudo -S -p '' "$@"; else sudo "$@"; fi; }

"$NODE_BIN" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' || { echo "Node 18+ is needed; set NODE_BIN." >&2; exit 1; }
bash "$APP/scripts/install-languagetool.sh"

for name in seo-languagetool seo-grammar-worker; do
  tmp="$(mktemp)"
  sed -e "s|@APP@|$APP|g" -e "s|@USER@|$RUN_AS|g" -e "s|@NODE@|$NODE_BIN|g" "$APP/grammar-service/systemd/$name.service" | tr -d '\r' > "$tmp"
  root install -m 644 "$tmp" "/etc/systemd/system/$name.service"
  rm -f "$tmp"
done
root systemctl daemon-reload
root systemctl enable seo-languagetool.service seo-grammar-worker.service
root systemctl restart seo-languagetool.service
for _ in $(seq 1 60); do curl -sf -m 5 http://127.0.0.1:8081/v2/languages >/dev/null && break; sleep 2; done
root systemctl restart seo-grammar-worker.service
sleep 3
bash "$APP/scripts/verify-languagetool.sh"

#!/usr/bin/env bash
# Stops and removes the two similarity services. The rest of the app keeps running, and saved scan data stays
# (the seo_minhash_* tables are never dropped). To remove the screen and route too, restore the *.bak-<tag> files
# listed in docs/minhash-deployment-report.md, rebuild, and restart seo-crawl.
set -uo pipefail
root() { if [ -n "${SUDO_PASSWORD:-}" ]; then printf '%s\n' "$SUDO_PASSWORD" | sudo -S -p '' "$@"; else sudo "$@"; fi; }
for name in seo-minhash-worker seo-minhash; do
  root systemctl disable --now "$name.service" 2>/dev/null
  root rm -f "/etc/systemd/system/$name.service"
done
root systemctl daemon-reload
echo "Similarity services removed."

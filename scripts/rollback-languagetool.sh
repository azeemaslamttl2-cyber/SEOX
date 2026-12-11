#!/usr/bin/env bash
# Stops and removes the grammar service and worker. The rest of the app keeps running and saved results stay
# (the seo_grammar_* tables are never dropped). To remove the screens too, restore the files listed in
# docs/languagetool-deployment-report.md and restart seo-crawl. Java 17 and grammar-service/dist can be left in place.
set -uo pipefail
root() { if [ -n "${SUDO_PASSWORD:-}" ]; then printf '%s\n' "$SUDO_PASSWORD" | sudo -S -p '' "$@"; else sudo "$@"; fi; }
for name in seo-grammar-worker seo-languagetool; do
  root systemctl disable --now "$name.service" 2>/dev/null
  root rm -f "/etc/systemd/system/$name.service"
done
root systemctl daemon-reload
echo "Grammar services removed."

#!/usr/bin/env bash
# Stops and disables the monitoring services. Keeps all data: the site_monitor_* tables, Uptime Kuma's database and the
# downloaded release stay, so running deploy-uptime.sh again resumes where it left off.
set -euo pipefail
root() { if [ -n "${SUDO_PASSWORD:-}" ]; then printf '%s\n' "$SUDO_PASSWORD" | sudo -S -p '' "$@"; else sudo "$@"; fi; }
root systemctl disable --now seo-monitor-worker.service seo-uptime.service
echo "Monitoring services stopped. Redeploy the previous application build to remove the menu entry."

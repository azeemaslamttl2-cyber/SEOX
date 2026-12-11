#!/usr/bin/env bash
# Read-only checks of the monitoring services. Exit code 1 when any check fails.
failed=0
check() { if eval "$2" >/dev/null 2>&1; then echo "OK    $1"; else echo "FAIL  $1"; failed=1; fi; }

check "Uptime Kuma running"          "systemctl is-active --quiet seo-uptime"
check "sync worker running"          "systemctl is-active --quiet seo-monitor-worker"
check "Uptime Kuma answers"          "curl -s -m 10 -o /dev/null http://127.0.0.1:3001/"
check "Uptime Kuma is local only"    "ss -ltn | grep -q '127.0.0.1:3001' && ! ss -ltn | grep -qE '(0\.0\.0\.0|\*|\[::\]):3001'"
APP_PORT="${APP_PORT:-$(ss -ltn 2>/dev/null | grep -oE ':(4173|3000|5173|8080)\b' | head -1 | tr -d ':')}"
if [ -n "$APP_PORT" ]; then
  check "app route needs sign-in"    "[ \"\$(curl -s -m 15 -o /dev/null -w '%{http_code}' http://127.0.0.1:$APP_PORT/api/tech-seo/monitoring/status)\" = 401 ]"
fi
exit $failed

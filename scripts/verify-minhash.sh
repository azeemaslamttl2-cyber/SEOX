#!/usr/bin/env bash
# Read-only checks of the similarity services and their route in the app.
set -u
APP="$(cd "$(dirname "$0")/.." && pwd)"
APP_URL="${APP_URL:-http://127.0.0.1:4173}"
failed=0
check() { if eval "$2" >/dev/null 2>&1; then echo "OK    $1"; else echo "FAIL  $1"; failed=1; fi; }

check "datasketch installed" "'$APP/minhash-service/.venv/bin/python' -c 'import datasketch'"
check "service running" "systemctl is-active --quiet seo-minhash.service"
check "worker running" "systemctl is-active --quiet seo-minhash-worker.service"
check "service answers" "curl -sf -m 10 http://127.0.0.1:8766/health | grep -q '\"ok\": true'"
check "service is local only" "ss -ltn | grep ':8766 ' | grep -q '127.0.0.1:8766' && ! ss -ltn | grep -Eq '(0\.0\.0\.0|\*|\[::\]):8766 '"
check "token required" "[ \"\$(curl -s -o /dev/null -w '%{http_code}' -m 10 -X POST -d '{}' http://127.0.0.1:8766/analyze)\" = 401 ]"
check "app route needs sign-in" "[ \"\$(curl -s -o /dev/null -w '%{http_code}' -m 20 '$APP_URL/api/seo/minhash/overview?projectId=x')\" = 401 ]"
exit $failed

#!/usr/bin/env bash
# Read-only checks of the grammar service, its worker and the route in the app.
set -u
APP_URL="${APP_URL:-http://127.0.0.1:4173}"
failed=0
check() { if eval "$2" >/dev/null 2>&1; then echo "OK    $1"; else echo "FAIL  $1"; failed=1; fi; }

check "service running" "systemctl is-active --quiet seo-languagetool.service"
check "worker running" "systemctl is-active --quiet seo-grammar-worker.service"
check "finds a grammar mistake" "curl -sf -m 90 --data 'language=en-US' --data-urlencode 'text=This are wrong.' http://127.0.0.1:8081/v2/check | grep -q '\"offset\"'"
check "service is local only" "ss -ltn | grep -q '127.0.0.1.*:8081 ' && ! ss -ltn | grep -Eq '(0\.0\.0\.0|\*|\[::\]):8081 '"
check "app route needs sign-in" "[ \"\$(curl -s -o /dev/null -w '%{http_code}' -m 20 '$APP_URL/api/content/writing-quality/overview?projectId=x')\" = 401 ]"
exit $failed

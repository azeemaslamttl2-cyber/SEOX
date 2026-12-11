#!/usr/bin/env bash
# Creates the Python environment for the similarity service and a shared service token. Safe to run again.
# Touches only minhash-service/ and, if the token is missing, appends one line to .env.local.
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE="$APP/minhash-service"
VENV="$SERVICE/.venv"
fail() { echo "INSTALL FAILED: $*" >&2; exit 1; }

[ -r /etc/os-release ] || fail "unsupported system (no /etc/os-release). Create the environment by hand from $SERVICE/requirements.txt."
. /etc/os-release
echo "System: ${PRETTY_NAME:-$ID}"

ok_python() { command -v python3 >/dev/null && python3 -c 'import sys, venv, ensurepip; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null; }
if ! ok_python; then
  case "${ID:-}" in
    ubuntu|debian)
      if [ "$(id -u)" = 0 ]; then apt-get update && apt-get install -y python3 python3-venv
      elif sudo -n true 2>/dev/null; then sudo apt-get update && sudo apt-get install -y python3 python3-venv
      else fail "Python 3.9+ with venv is missing. Run: sudo apt-get install -y python3 python3-venv"; fi ;;
    *) fail "install Python 3.9+ with the venv module, then run this again." ;;
  esac
  ok_python || fail "Python 3.9+ with venv is still not available."
fi
echo "Python: $(python3 -V)"

[ -x "$VENV/bin/python" ] || python3 -m venv "$VENV"
"$VENV/bin/python" -m pip install --quiet --disable-pip-version-check --upgrade pip
"$VENV/bin/python" -m pip install --quiet --disable-pip-version-check -r "$SERVICE/requirements.txt"
"$VENV/bin/python" -c 'import datasketch; print("datasketch", datasketch.__version__)'
(cd "$SERVICE" && "$VENV/bin/python" -m unittest -q test_engine) || fail "the MinHash tests did not pass."

# One token, known to the app (.env.local) and to the service (service.env).
touch "$APP/.env.local"
TOKEN="$(sed -n 's/^MINHASH_TOKEN=//p' "$APP/.env.local" | head -n1 | tr -d '\r"'"'")"
if [ -z "$TOKEN" ]; then
  TOKEN="$("$VENV/bin/python" -c 'import secrets; print(secrets.token_hex(32))')"
  [ -z "$(tail -c1 "$APP/.env.local")" ] || printf '\n' >> "$APP/.env.local"
  printf 'MINHASH_TOKEN=%s\n' "$TOKEN" >> "$APP/.env.local"
  echo "Added MINHASH_TOKEN to .env.local"
fi
( umask 077; printf 'MINHASH_TOKEN=%s\n' "$TOKEN" > "$SERVICE/service.env" )
echo "Install complete."

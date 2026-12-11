#!/usr/bin/env bash
# Installs Java 17 (leaving the system's default Java as it was) and the official LanguageTool distribution. Safe to run again.
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$APP/grammar-service/dist"
LT_VERSION=6.6
SHA256=53600506b399bb5ffe1e4c8dec794fd378212f14aaf38ccef9b6f89314d11631
JAVA=/usr/lib/jvm/java-17-openjdk-amd64/bin/java
fail() { echo "INSTALL FAILED: $*" >&2; exit 1; }
root() { if [ -n "${SUDO_PASSWORD:-}" ]; then printf '%s\n' "$SUDO_PASSWORD" | sudo -S -p '' "$@"; else sudo "$@"; fi; }

[ -r /etc/os-release ] && . /etc/os-release
echo "System: ${PRETTY_NAME:-unknown}"
if [ ! -x "$JAVA" ]; then
  case "${ID:-}" in ubuntu|debian) ;; *) fail "install a Java 17 runtime, then point seo-languagetool.service at it." ;; esac
  before="$(readlink -f "$(command -v java)" 2>/dev/null || true)"
  root apt-get update
  root env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y --no-install-recommends openjdk-17-jre-headless
  # The package would make Java 17 the default; other software keeps the Java it had.
  [ -n "$before" ] && [ -x "$before" ] && root update-alternatives --set java "$before"
fi
[ -x "$JAVA" ] || fail "Java 17 is not available."
echo "Java: $("$JAVA" -version 2>&1 | head -n1)"
command -v unzip >/dev/null || root env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y unzip

if [ ! -f "$DIST/LanguageTool-$LT_VERSION/languagetool-server.jar" ]; then
  mkdir -p "$DIST"
  free_kb="$(df -Pk "$DIST" | awk 'NR==2 {print $4}')"
  [ "$free_kb" -gt 2000000 ] || fail "less than 2 GB free disk space."
  zip="$DIST/LanguageTool-$LT_VERSION.zip"
  curl -fSL --retry 3 --max-time 900 -o "$zip" "https://languagetool.org/download/LanguageTool-$LT_VERSION.zip"
  echo "$SHA256  $zip" | sha256sum -c - || fail "the download does not match the expected checksum."
  unzip -q -o "$zip" -d "$DIST"
  rm -f "$zip"
fi
echo "LanguageTool $LT_VERSION is installed."

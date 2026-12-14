#!/usr/bin/env bash
# Runs scripts/check-deploy.sh against fake git and docker commands.
set -euo pipefail

ROOT=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/repo/scripts"
cp "$ROOT/scripts/check-deploy.sh" "$TMP/repo/scripts/"

cat > "$TMP/bin/git" <<'EOF'
#!/bin/sh
case "$1" in
  fetch) exit 0 ;;
  rev-parse) [ "$2" = HEAD ] && cat "$FAKE/head" || echo aaa ;;
  status) cat "$FAKE/status" ;;
esac
EOF
# Docker integration and failure cases are covered by check-containers-test.py.
printf '%s\n' 'import sys' 'sys.exit(0)' > "$TMP/repo/scripts/check-containers.py"
cat > "$TMP/bin/docker" <<'EOF'
#!/bin/sh
case "$*" in
  'compose version --short') cat "$FAKE/host-version" ;;
  'exec '*' docker compose version --short') cat "$FAKE/version.$2" 2>/dev/null || exit 1 ;;
  *) echo "unexpected docker $*" >&2; exit 2 ;;
esac
EOF
chmod +x "$TMP/bin/git" "$TMP/bin/docker"
export PATH="$TMP/bin:$PATH" FAKE="$TMP/state"

reset() {
  local watcher
  rm -rf "$FAKE"; mkdir -p "$FAKE"
  echo 5.8.1 > "$FAKE/host-version"
  for watcher in gluetun-watcher gluetun-torrserver-watcher gluetun-rezka-watcher; do
    cp "$FAKE/host-version" "$FAKE/version.$watcher"
  done
  echo aaa > "$FAKE/head"; : > "$FAKE/status"
}
expect() { # expect <pass|fail> <name> [pattern]
  local out rc=0
  out=$("$TMP/repo/scripts/check-deploy.sh" 2>&1) || rc=$?
  if [ "$1" = pass ] && [ "$rc" -ne 0 ] || [ "$1" = fail ] && [ "$rc" -eq 0 ]; then
    printf 'FAIL %s (rc=%s)\n%s\n' "$2" "$rc" "$out"; exit 1
  fi
  if [ -n "${3:-}" ] && ! grep -q -- "$3" <<<"$out"; then
    printf 'FAIL %s: missing %s\n%s\n' "$2" "$3" "$out"; exit 1
  fi
  echo "ok $2"
}

reset; expect pass clean 'deployment checks passed'
for watcher in gluetun-watcher gluetun-torrserver-watcher gluetun-rezka-watcher; do
  reset; echo 2.39.1 > "$FAKE/version.$watcher"
  expect fail "stale-$watcher" "Compose version mismatch in $watcher"
done
reset; rm "$FAKE/version.gluetun-rezka-watcher"
expect fail missing-plugin 'Compose unavailable in gluetun-rezka-watcher'
reset; echo bbb > "$FAKE/head"; expect fail behind-origin 'not at origin/main'
reset; echo ' M compose.yml' > "$FAKE/status"; expect fail dirty 'local changes'
reset; echo 'raise SystemExit(1)' > "$TMP/repo/scripts/check-containers.py"
expect fail container-check
python3 -B "$ROOT/tests/check-containers-test.py"

#!/usr/bin/env bash
# Deployment check, run on the Docker host from the checkout: the checkout is
# clean at origin/main, Compose plans no container changes beyond Watchtower's
# stale image labels, and every service is running (one-shot jobs may exit 0).
set -euo pipefail
cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.."

fail=0
git fetch -q origin
if [[ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]]; then
    echo "Checkout is not at origin/main"; fail=1
fi
status=$(git status --porcelain)
if [[ -n "$status" ]]; then
    git status --short; echo "Checkout has local changes"; fail=1
fi

# Catch a different CLI plugin before a VPN rotation rewrites a child config hash.
host_compose=$(docker compose version --short)
for watcher in gluetun-watcher gluetun-torrserver-watcher gluetun-rezka-watcher; do
    if ! version=$(docker exec "$watcher" docker compose version --short </dev/null); then
        echo "Compose unavailable in $watcher"; fail=1
    elif [[ -z "$version" || "$version" != "$host_compose" ]]; then
        echo "Compose version mismatch in $watcher ($version vs host $host_compose)"; fail=1
    fi
done

python3 scripts/check-containers.py || fail=1
((fail == 0)) || exit 1
echo "Checkout is clean at origin/main and deployment checks passed"

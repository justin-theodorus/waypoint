#!/usr/bin/env bash
# Install everything a fresh checkout needs. Safe to run again.
# Fails when a lockfile does not match its manifests.
# Usage: scripts/setup.sh
set -euo pipefail
unset CDPATH

cd "$(dirname "$0")/.."

missing=0
for tool in uv node pnpm docker; do
  command -v "$tool" >/dev/null || { echo "setup: $tool is not installed (see docs/development.md)" >&2; missing=1; }
done
[ "$missing" -eq 0 ] || exit 1

uv sync --all-packages --locked
pnpm install --frozen-lockfile
# Playwright heeds this variable only when npm installs it. CI sets it where no browser is needed.
[ -n "${PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD:-}" ] \
  || pnpm --filter @waypoint/board exec playwright install --only-shell chromium

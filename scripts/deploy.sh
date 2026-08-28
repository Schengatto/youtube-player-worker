#!/usr/bin/env bash
# Deploys tube-too-proxy to Cloudflare after checking that it builds and passes its tests.
# Usage: ./scripts/deploy.sh
set -euo pipefail

cd "$(dirname "$0")/.."

WORKER_URL="https://tube-too-proxy.libre-tube.workers.dev"
SMOKE_CHANNEL="UC_x5XG1OV2P6uZZ5FSM9Ttw" # Google for Developers, uploads often

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$1"; }

step "Tests"
# pnpm run test fails on ERR_PNPM_IGNORED_BUILDS here, so call vitest directly.
npx vitest run

step "Type check"
npx tsc --noEmit

step "Cloudflare login"
if ! npx wrangler whoami >/dev/null 2>&1; then
  echo "Not logged in, opening the browser..."
  npx wrangler logout >/dev/null 2>&1 || true
  npx wrangler login
fi
npx wrangler whoami | grep -i 'logged in' || true

step "Deploy"
npx wrangler deploy

step "Smoke test"
status=$(curl -s -o /dev/null -w '%{http_code}' \
  "${WORKER_URL}/channels/recent?ids=${SMOKE_CHANNEL}&days=30")
if [ "$status" != "200" ]; then
  echo "Smoke test failed: /channels/recent returned HTTP $status" >&2
  exit 1
fi

radio=$(curl -s "${WORKER_URL}/radio?artist=Daft%20Punk&track=Da%20Funk&limit=3")
if ! grep -q '"videos"' <<<"$radio"; then
  echo "Smoke test failed: /radio returned $radio" >&2
  exit 1
fi
if grep -q '"videos":\[\]' <<<"$radio"; then
  echo "Smoke test warning: /radio resolved no video (check LASTFM_API_KEY)" >&2
  exit 1
fi
echo "OK: ${WORKER_URL} is live"

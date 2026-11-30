#!/usr/bin/env bash
# Build the mainnet site and upload it to Cloudflare Pages.
#
#   marketplace/scripts/deploy-pages.sh            # production (mingomart.nakamingos.io)
#   marketplace/scripts/deploy-pages.sh preview    # a preview URL only
#
# Needs `npx wrangler login` (run from marketplace/) once on this machine. The vite build replaces and then deletes
# src/environments/environment.ts, so this script keeps a copy and puts it back afterwards.
set -euo pipefail

PROJECT="${PAGES_PROJECT:-mingomart}"
BRANCH=main
[[ "${1:-}" == "preview" ]] && BRANCH=preview

cd "$(dirname "$0")/.."
ENV_FILE=src/environments/environment.ts
BACKUP=""
if [[ -f "$ENV_FILE" ]]; then
  BACKUP="$(mktemp)"
  cp "$ENV_FILE" "$BACKUP"
fi
restore() {
  if [[ -n "$BACKUP" ]]; then cp "$BACKUP" "$ENV_FILE"; rm -f "$BACKUP"; fi
}
trap restore EXIT

yarn build:mainnet
OUT="$(ls -td dist/mingo-mart-mainnet_* | head -1)"
echo "Deploying $OUT to Cloudflare Pages project \"$PROJECT\" (branch $BRANCH)"
npx --no-install wrangler pages deploy "$OUT" --project-name "$PROJECT" --branch "$BRANCH" --commit-dirty=true

#!/usr/bin/env bash
# Updates the relay to the newest indexer image. GitHub Actions runs this over SSH after each push
# to development that touches the indexer (.github/workflows/deploy-indexer.yml). The deploy key in
# /root/.ssh/authorized_keys can run only this script. Running it by hand on the server works too.
set -euo pipefail

# Everything runs inside main() so that `git pull` rewriting this file mid-run can't confuse bash.
main() {
  cd "$(dirname "$(readlink -f "$0")")"

  # The compose file, Caddyfile and this script come from the repo
  git -C /opt/mingomart pull --ff-only --quiet

  docker compose pull --quiet indexer
  docker compose up -d

  # Pick up Caddyfile changes. Caddy rejects a broken Caddyfile and keeps the old one running.
  docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile \
    || echo "Caddy reload failed; it is still running the previous Caddyfile"

  # Drop the image that was just replaced
  docker image prune -f > /dev/null
  docker compose ps
}

main "$@"
exit

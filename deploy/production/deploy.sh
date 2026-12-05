#!/usr/bin/env bash
# Deploys the production stack from the committed code on the current branch.
# Usage: deploy/production/deploy.sh          (refuses a dirty tree; builds from the working tree, which is clean)
# See docs/PRODUCTION.md. Only run this when you intend to change production.
set -euo pipefail
cd "$(dirname "$0")"
repo="$(git rev-parse --show-toplevel)"
cd "$repo"
if [ -n "$(git status --porcelain)" ]; then
  echo "Refusing to deploy: the working tree has uncommitted changes. Commit first." >&2
  exit 1
fi
[ -s deploy/production/secrets/app_token ] || { echo "Missing deploy/production/secrets. See docs/PRODUCTION.md." >&2; exit 1; }
cd deploy/production
# SELinux (Enforcing here): secret files need the container label, or the containers get EACCES on /run/secrets.
if command -v getenforce >/dev/null 2>&1 && [ "$(getenforce)" = "Enforcing" ]; then
  chcon -t container_file_t secrets/* || echo "warning: could not relabel production secrets" >&2
fi
docker compose up -d --build
commit="$(git -C ../.. rev-parse --short HEAD)"
echo "$commit" > .deployed-commit
# Address the health check uses. Read from the environment or .env, same values as compose.yaml.
env_value() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -1 | tr -d '\r'; }
port="${PROD_PORT:-$(env_value PROD_PORT)}"; port="${port:-8790}"
check_host="${PROD_CHECK_HOST:-${PROD_BIND:-$(env_value PROD_BIND)}}"; check_host="${check_host:-127.0.0.1}"
[ "$check_host" = "0.0.0.0" ] && check_host="127.0.0.1"
url="http://$check_host:$port/healthz"
for i in $(seq 1 30); do
  if curl -fsS "$url" >/dev/null 2>&1; then
    echo "production healthy at $url (commit $commit)"
    exit 0
  fi
  sleep 2
done
echo "production did not answer $url in time; check: docker compose logs app" >&2
exit 1

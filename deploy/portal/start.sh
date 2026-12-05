#!/bin/sh
# Container start (see Dockerfile). Order matters:
#  0. Refuse to start if a secret is missing or empty. Otherwise the MCP server runs but the app's panel fails silently.
#  1. Create the state files, then import the legacy key and hosts once (before the MCP server reads hosts.yaml).
#  2. Start the admin API in the background (the app's panel calls it on :8001). healthcheck.py checks it.
#  3. Start portal-mcp-server on :8000 in the foreground. Its bearer token comes from a secret file, not the image.
# Paths come from the environment (set in compose.yaml), with the container defaults below.
set -eu

TOKEN_FILE="${PORTAL_TOKEN_FILE:-/run/secrets/portal_token}"
ADMIN_TOKEN_FILE="${PORTAL_ADMIN_TOKEN_FILE:-/run/secrets/portal_admin_token}"
STATE_DIR="${PORTAL_STATE_DIR:-/state/ssh}"

need_secret() {
  if [ ! -f "$2" ]; then
    echo "portal: secret $1 is missing: $2 (see docs/UPGRADING.md)" >&2
    exit 1
  fi
  if [ -z "$(tr -d ' \t\r\n' < "$2")" ]; then
    echo "portal: secret $1 is empty: $2 (see docs/UPGRADING.md)" >&2
    exit 1
  fi
}
need_secret portal_token "$TOKEN_FILE"
need_secret portal_admin_token "$ADMIN_TOKEN_FILE"

mkdir -p "$STATE_DIR"
[ -f "$STATE_DIR/hosts.yaml" ] || printf 'hosts: {}\n' > "$STATE_DIR/hosts.yaml"
python3 /usr/local/bin/portal-admin.py --import-only
python3 /usr/local/bin/portal-admin.py &

PORTAL_AUTH_TOKEN="$(cat "$TOKEN_FILE")"
export PORTAL_AUTH_TOKEN
exec python3 /usr/local/bin/portal-serve.py --transport streamable_http --host 0.0.0.0 --port 8000

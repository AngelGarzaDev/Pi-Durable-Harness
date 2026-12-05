#!/bin/sh
# Container start (see Dockerfile). Order matters:
#  1. Create the state files, then import the legacy key and hosts once (before the MCP server reads hosts.yaml).
#  2. Start the admin API in the background (the app's panel calls it on :8001).
#  3. Replace this shell with portal-mcp-server on :8000. Its bearer token comes from a secret file, not the image.
set -eu
mkdir -p /state/ssh
[ -f /state/ssh/hosts.yaml ] || printf 'hosts: {}\n' > /state/ssh/hosts.yaml
python3 /usr/local/bin/portal-admin.py --import-only
python3 /usr/local/bin/portal-admin.py &
PORTAL_AUTH_TOKEN="$(cat /run/secrets/portal_token)"
export PORTAL_AUTH_TOKEN
exec python3 /usr/local/bin/portal-serve.py --transport streamable_http --host 0.0.0.0 --port 8000

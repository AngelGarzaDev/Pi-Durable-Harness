#!/usr/bin/env bash
# start-agent-workspace.sh <name> <actor>
#
# Asks avcd (over its unix socket) to create a workspace clone of `main`
# and prints the clone's mount path on stdout. Run on the host that runs
# avcd (see docs/AVC-CONTAINER-PROPOSAL.md; proposal only until approved).
#
# Required environment:
#   AVCD_SOCKET   path to the avcd unix socket
#   AVCD_TOKEN    bearer token for avcd
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <name> <actor>" >&2
  exit 1
fi

NAME="$1"
ACTOR="$2"

if [ -z "${AVCD_SOCKET:-}" ]; then
  echo "avc: usage: AVCD_SOCKET is not set" >&2
  exit 1
fi
if [ -z "${AVCD_TOKEN:-}" ]; then
  echo "avc: usage: AVCD_TOKEN is not set" >&2
  exit 1
fi

RESPONSE="$(curl -sS --unix-socket "$AVCD_SOCKET" \
  -H "Authorization: Bearer $AVCD_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"$NAME\",\"actor\":\"$ACTOR\"}" \
  http://localhost/workspaces)"

PATH_OUT=""
if command -v jq >/dev/null 2>&1; then
  PATH_OUT="$(printf '%s' "$RESPONSE" | jq -r '.path // empty')"
else
  PATH_OUT="$(printf '%s' "$RESPONSE" \
    | sed -n 's/.*"path"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    | head -n 1)"
fi

if [ -z "$PATH_OUT" ]; then
  echo "avc: error: could not create workspace (avcd response: $RESPONSE)" >&2
  exit 1
fi

printf '%s\n' "$PATH_OUT"

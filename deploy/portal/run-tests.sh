#!/bin/sh
# Runs the portal admin unit tests inside the portal image (asyncssh, mcp, pyyaml live there).
# Files are copied in with docker cp: bind mounts are not readable in this container runtime.
set -eu
cd "$(dirname "$0")"
docker build -q -t pi-durable-web-portal:local . >/dev/null
cid=$(docker create -w /t pi-durable-web-portal:local python3 -W ignore -m unittest -v test_admin)
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
docker cp . "$cid:/t"
docker start -a "$cid"

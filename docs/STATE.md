# STATE (rewritten 2026-11-28, after P7)

## Repo / branch
/var/home/angel/Pi/durable-web. Branch agent/a-portal-mcp (remote origin, pushes only to this branch; never main, never force).

## Summary
Portal MCP (option 1): separate `portal` container runs the pinned portal-mcp-server 4.0.3 over HTTP; the app manages the SSH key and hosts from a GUI panel (P1-P5); docs and live check (P6-P7) done.
Live check on the test target pi-ssh-test-target-1 passed: key via GUI, host pinned with fingerprint, portal-test ok, portal MCP remote_exec ok (root via sudo).
Fixes found by the live check (commits c169c1d, 9395932): OpenSSH key format, portal-ssh volume ownership, healthcheck 401, portal retry, Host allowlist for the app's `portal:8000` name, local_exec blocked for the model.

## Current task
Push the branch (docs commit), then stop: the approved plan "Plan: portal-mcp-server as remote-machine tools" is complete.

## How to run
- npm run typecheck && npm test (about 3 min, 323 tests)
- Dev: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz -> ok
- After any `docker compose up`, reattach the test network (dev only): docker network connect pi-ssh-test_lab pi-durable-web-app-1 ; ... pi-durable-web-portal-1
- SSH test target: docker compose -f deploy/ssh-test/compose.yaml up -d (lab@127.0.0.1:2222, key secrets/portal_test_key)

## Known failures / open
- The test-network attach is manual (not in compose); a real-host deployment would need the host's network route instead.
- Portal has egress to the internet, unrestricted (DESIGN.md "Remote machines").
- Earlier test chats and files in workspace/app-data untouched; do not delete without approval.
- Prod (192.168.1.10) not touched.

## Needs you
- Name a real SSH host for a second live check (needs your OK to add the public key to its authorized_keys).
- Decide whether to restrict portal commands per host (currently full access, user decision m00104).

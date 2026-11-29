# STATE (rewritten 2026-11-28 ~20:50)

## Repo location
/var/home/angel/Pi/durable-web (moved from Pi/host/durable-web). Branch agent/a-portal-mcp.

## Autonomy
User rule (m00159): once a multi-step plan is approved, finish all its steps. Pause only for issues or needs-user items. See docs/WORKFLOW.md "Autonomy".

## Current task (agent_a)
Portal MCP integration, option 1: GUI key and host management (docs/PLAN.md "Plan: portal-mcp-server as remote-machine tools").
- Done and committed: P0 test SSH target (deploy/ssh-test), P1 src/portal-keys.ts, P2 deploy/portal container, P3 McpManager portal server.
- Done, NOT yet committed: P4 src/portal.ts (PortalStore), WS messages in src/server.ts (portal-status/keygen/scan/host-add/host-remove/test), McpManager.callTool, openssh-client in Dockerfile app stage, portal known_hosts symlink in deploy/portal/Dockerfile CMD, tests/portal-ws.test.ts (15 tests). Suite 316/316 passed. Docs (PLAN ticked, NOTES P4 section) written.
- Next: commit P4; then P5 browser panel (settings UI for key, hosts, scan/confirm, test, remove); P6 docs + dev deploy; P7 live check against pi-ssh-test-target-1 (needs portal container attached to network pi-ssh-test_lab; not yet done).

## How to run
- npm run typecheck && npm test (about 3 min)
- Dev: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz -> ok
- SSH target: docker compose -f deploy/ssh-test/compose.yaml up -d ; ssh -i secrets/portal_test_key -p 2222 lab@127.0.0.1
- Portal alone: docker compose up -d portal (bearer from secrets/portal_token)

## Known failures / open
- Portal container has tools+egress networks only; to reach pi-ssh-test target it needs `docker network connect pi-ssh-test_lab <portal container>` for P7 (decide and record).
- Test chats and files in workspace/app-data untouched; do not delete without approval.
- Prod (pi.thevibeden.uk = 192.168.1.10) not reachable from here; do not touch without user.

## Needs you
- Nothing blocking. P7 needs a target host the user names and OK to add the key to its authorized_keys (test target is local and fine).

# STATE (rewritten 2026-11-28 ~20:35)

## Repo location
/var/home/angel/Pi/durable-web (moved from Pi/host/durable-web by user). AGENTS.md and docs/WORKFLOW.md updated.

## Current task (agent_a, branch agent/a-portal-mcp)
Portal MCP integration, option 1 with GUI key and host management (docs/PLAN.md "Plan: portal-mcp-server as remote-machine tools").
- Done: P0 test SSH target (deploy/ssh-test, container pi-ssh-test-target-1, lab@127.0.0.1:2222, passwordless sudo). Key secrets/portal_test_key (gitignored). portal-mcp-server remote_exec verified over stdio.
- Next: P1 src/portal-keys.ts (keygen, fingerprint, hosts.yaml writer as MAPPING under `hosts:`, known_hosts) + tests. Then P2 compose service `portal`.
- User said (m00104): start with full access; restrict later.

## How to run
- npm run typecheck && npm test (about 3 min)
- Dev: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz -> ok
- SSH target: docker compose -f deploy/ssh-test/compose.yaml up -d ; ssh -i secrets/portal_test_key -p 2222 lab@127.0.0.1

## Known failures
- Test chats and files in workspace/app-data untouched; do not delete without approval.
- Prod (pi.thevibeden.uk = 192.168.1.10) not reachable from here; do not touch without user.

## Needs you
- prod2 repo layout (from earlier). Nothing new.

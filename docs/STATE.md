# STATE (rewritten 2026-12-05)

## Repo / branch
/var/home/angel/Pi/durable-web. Working branch agent/a-portal-allowlist (from origin/main). Never push to main directly; PR then merge (docs/WORKFLOW.md).

## Summary
- Portal architecture rework (user m01542: "plan and implement"). Plan in docs/PLAN.md "Plan: portal architecture rework".
- A1 done: model allowlist (remote_exec only). Suite passes.
- A2 (portal owns SSH, admin API) and A3 (deploy/uid/docs) not started.

## Current task
A1 PR to main, then A2.

## How to run
- npm run typecheck && npm test (about 3 min)
- Dev: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz -> ok

## Known failures / open
- TrueNAS "No user exists for uid 3013" (Test button): cause is OpenSSH in app image with uid not in passwd. Fixed by A2/A3; quick workaround: build with APP_UID=3013 or drop user: override on TrueNAS stack (user's stack, not in repo).
- Delete /tmp/truenas/portal_key.pub on htpc (it holds the dev portal key, not TrueNAS's).
- Audio URL Save "closes dialog" (m01255) not reproduced.

## Needs you
- Create secrets/portal_token on TrueNAS, then redeploy.
- Host-name rule: keep current message (default) or allow leading -/_?

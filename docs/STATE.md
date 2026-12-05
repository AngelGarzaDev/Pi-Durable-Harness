# STATE (rewritten 2026-12-05)

## Repo / branch
/var/home/angel/Pi/durable-web. Branch agent/a-state-pr19 (from origin/main; PR #19 and #20 merged). Never push to main directly; PR then merge (docs/WORKFLOW.md).

## Summary
- Portal architecture rework (user m01542). Plan in docs/PLAN.md "Plan: portal architecture rework".
- A1 done (PR #17): model allowlist, remote_exec only.
- A2 done: portal container owns SSH key, host pins and hosts. Admin API deploy/portal/admin.py on :8001 (own token secrets/portal_admin_token). App calls it over HTTP (src/portal.ts) and no longer has an SSH client. Legacy key and pins are imported once on start (deploy/portal/start.sh).
- A3 done: docs (DESIGN.md, NOTES.md), Dockerfile and compose cleanup (no portal-ssh volume in the app).
- Keygen is now audited (src/server.ts, portal-audit.log), with a test.
- Dev deploy verified 2026-12-05 (also after the SELinux fix): /healthz ok; admin /status returns the imported key and hosts; deploy/portal/run-tests.sh 22 OK; npm run typecheck && npm test 352/352.

## Current task
None. A2/A3 merged (PR #19, merge 1abae90). Next: the review items above (optional, LOW) or the Needs-you items.

## How to run
- npm run typecheck && npm test
- deploy/portal/run-tests.sh (Python admin + MCP tests, in the portal image)
- Dev: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz -> ok

## Known failures / open
- Dev: a secret created by hand can get SELinux label user_home_t and then the container gets EACCES. Fix: chcon -t container_file_t secrets/<file> (done for portal_admin_token).
- deploy/dockhand/compose.yaml and deploy/production/compose.yaml have NO portal service. Remote tools do not work from those stacks until it is added (not done; needs a decision on TrueNAS secrets).
- Review items from /tmp/review-findings.md not yet folded: 2 (register without known_hosts), 6 (removeHost order), 7 (tmp file cleanup), 8 (IPv4 999.x accepted by HOST_RE, harmless: just an unresolved name), 9, 10 (error.message in stderr), 11 (scan/test not reauth-gated; no state change), 13 (pip hashes), 14, 15. Item 5 (keygen audit) fixed.
- Audio URL Save "closes dialog" (m01255) not reproduced.
- Tier-2 history summaries written during compression were partly reconstructed; trust git log and docs over them.

## Needs you
- TrueNAS: create secrets/portal_admin_token there (and portal_token if missing), then redeploy with the portal service.
- Host-name rule: keep current message (default) or allow leading -/_?
- Delete /tmp/truenas/portal_key.pub on htpc (it holds the dev portal key).

## Delete chat (agent_b)
- Soft delete implemented on agent/b-delete-chat: hidden-chats.json, × button in sidebar, WS "delete".
- Tests: unit + WS e2e; suite 359 pass / 0 fail.
- Next: open PR, then hard-delete decision (needs user confirmation).

# STATE (2026-12-05)

## agent_a: message threads (merged in PR #76, 1994a3c)
- Threads on by default (src/message-threads.ts; PI_MESSAGE_THREADS=off rolls back). Tool-change thinking guard fixes HTTP 400 signature errors (src/harness.ts).
- Tests: npm test 566 pass. Live: scripts/threads-long-live.mts passes (see docs/NOTES.md 2026-12-05).
- Open: 429 on haiku cause (console needed); not deployed to docker; threads give latency only (no ITPM saving measured).

agent_a: sandbox path consistency (branch agent/a-sandbox-path). Bash in a folder chat now runs at /workspace/<folder>, the same path the file tools and the location line use. Prompt names no path; only the location line does.

## Current task
Commit, push the branch, open PR into main, merge with a merge commit once `npm run typecheck && npm test` passes on the head. Record PR number and merge SHA in docs/NOTES.md.

## How to run
- npm run typecheck && npm test
- Dev deploy: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz returns ok.
- Live sandbox check: scripts/live-sandbox-check.mjs (see NOTES 2026-12-05).

## Known / open
- Scroll-follow (agent/scroll-follow, PR #66 merged) not checked in a real browser.
- `ps` missing in runner image (pre-existing, harmless).

## Needs you
- Prod runner (pi-durable-prod-runner-1): bash is refused because deploy/production/compose.yaml lacks seccomp=unconfined. Approve adding it and a prod redeploy (docs/PRODUCTION.md). Details in docs/NOTES.md 2026-12-05 prod bash entry.

## agent_b: taller settings page (branch agent/b-settings-height-clean)
- Global settings dialog CSS (public/index.html) is taller and shrinks on small screens. Suite run on this branch before PR.
- Browser visual check still open (needs sign-in).

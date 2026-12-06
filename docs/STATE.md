# STATE

## Current (agent_b, branch agent/b-browser-gui-checks)
- Browser GUI attempt 2026-12-06 (user: use the browser for GUI tests): the harness interactive browser tool DOES work — `open https://example.com` loaded Example Domain, `snapshot -i` returned link "Learn more" [ref=e1]. This corrects the old STATE claim "no interactive browser tool".
- But it cannot reach this app: `open http://127.0.0.1:18787/` (dev stack) returned "non-public IP addresses cannot be opened". Browser tool is public-sites only; the app is 127.0.0.1/LAN only by design. So sign-in GUI checks (PLAN: SH2, FS2, G3, FD4, sidebar resize, portal re-auth/secrets investigation) are still NOT done — not ticked.
- Dev stack (TrueNAS, separate from harness): project `pi-durable-web-dev-verify`, port `127.0.0.1:18787`, at main `7802d32` plus local docs commits. Keep running. Existing harness containers (`pi-durable-web-app-1`, `pi-durable-web-runner-1`, `pi-durable-web-portal-1`) untouched.

## Next step
- User decision needed for GUI checks: (a) a public/tunnel URL for a dev stack, or (b) run agent-browser inside the dev runner on TrueNAS via SSH (its Chrome can reach the app container), or (c) keep sign-in checks manual. Until then, do not tick GUI items.
- Then commit these docs on agent/b-browser-gui-checks; push/PR needs user approval.

## How to run / test
- `npm run typecheck && npm test`: typecheck clean 2026-12-06. Suite: 684 tests, 679 pass, 2 fail, 3 skipped on rerun (first run had 5 extra flaky fails). The 2 fails are pre-existing `tests/runner-browser.test.ts` sandbox failures (see NOTES).
- Dev stack health (from TrueNAS): `curl -s http://127.0.0.1:18787/healthz` = `ok`. Harness health: `http://127.0.0.1:8787/healthz`.

## Known / needs user
- Push/PR for agent/b-discovery-dev-verify (6 local commits) and this branch needs user approval. Never print/commit secrets.
- Prod changes, OpenAI/Meta keys, tool-result stubbing policy: see docs/IDEAS.md.

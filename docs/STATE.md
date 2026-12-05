# STATE (agent_b, 2026-12-03)

## Current task
Bug: the "A newer version of Pi Durable is running. Reload to update." bar never went away.
Branch: agent/b-fix-update-bar (from origin/main 7977c83).

## Done
- Cause: inline `style="display:flex"` on #updatebar overrode the `hidden` attribute.
- Fix: CSS rule for #updatebar, `[hidden]{display:none !important}` (public/index.html).
- Tests: tests/update-bar.test.ts (2). Fail before, pass after. Full suite: 351 pass, 0 fail.

## Next step
1. Commit, push branch agent/b-fix-update-bar (askpass recipe), open PR into main.
2. Dev redeploy: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz -> ok.

## How to run
- npm run typecheck && npm test (about 3 min)

## Needs you
- Nothing yet. Note: this checkout was on agent/b-resize-chats; I switched to main, then created the fix branch.

# STATE (2026-11-28)

## Done this session
- Upload limit removed (7fe36d6), S3 approval-gated git push (954c680), prod "connecting…" fix (80bead1), pushed to origin main (1f2a310).
- Git remote now set in the GUI (settings panel "Git remote"), stored in settings.json. Committed as the next commit; see git log.
- Prod: 80bead1 (healthy). Dev: current HEAD. Suite: 247 pass, typecheck clean.

## Next step
1. Push the GUI git-remote commit (askpass recipe in AGENTS.md; record in NOTES).
2. Ask user before redeploying prod (deploy.sh needs an app-data backup first).

## Open
- Per-project secret grants: design in docs/DESIGN.md, steps G1-G5 in docs/PLAN.md. Not started. Blocking question: may granted secrets reach bash runs (model could read them)?
- Live haiku run of the approval card and whether the model calls git_push (needs user OK for a model call and a real remote).
- Model does not get a system-prompt line about git_push (decision pending).
- Per-project secrets or one global set (user has not answered).
- S4: new prod host with master key and app token (SSH step), not started.
- Folder picker browser check on dev (not blocking).

## How to run
- npm run typecheck && npm test
- docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz

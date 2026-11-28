# STATE

## Current task
Per-folder secret grants for github_repo_token (docs/PLAN.md G1-G4 done; G3 browser check open).
Done this session: grant store (src/secret-grants.ts), github_read tool (src/github-read.ts), git_push
refuses without grant (src/push-approval.ts), WS "secret-grant" (re-auth, audited, src/server.ts), Secrets
panel checkboxes (public/app.js renderGrants), sidebar "GitHub" badge (renderChats). Runner upload race fixed
(runner/server.ts handleUpload: temp removed before reply). Suite 263 pass.

## Exact next step
1. Commit the grant UI and tests (files: src/server.ts, src/secret-store.ts, public/app.js, public/index.html,
   tests/secrets-ws.test.ts, runner/server.ts, tests/runner-http.test.ts, docs).
2. Push to origin main with the askpass recipe (AGENTS.md), record the range in docs/NOTES.md.
3. `docker compose up -d --build` in durable-web, curl -s http://127.0.0.1:8787/healthz -> ok.
4. Browser check on dev (G3): Secrets panel grant checkbox, badge on folder header, refusal text in a chat.

## How to run / test
- npm run typecheck && npm test (263 tests)
- Dev: docker compose up -d --build ; healthz on 127.0.0.1:8787
- Prod (192.168.1.30:8790) runs 80bead1 (no grants, no GUI git remote). Deploy only with user OK (deploy/production/deploy.sh makes a backup first).

## Known failures / needs you
- Prod not on latest (grants, GUI git remote). Needs OK.
- S4: new prod host with master key and app token needs one SSH step (docs/PLAN.md). Not started.
- Live haiku run of the approval card and the github_read refusal on dev: needs OK (model call costs).
- Open question: per-project secrets beyond GitHub, and bash exposure (G5) not decided.
- Earlier: model write then read ENOENT on turn-test.txt, not investigated.

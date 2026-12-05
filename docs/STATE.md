# STATE (2026-12-05)

agent_b: sidebar × hidden until row hover merged to main (PR #56, 18312a8e). Not yet deployed; needs visual check on dev.

## Current task
About section (branch agent/b-about-dialog): About button + dialog with code attributions; bottom credit line removed. Tests pass (490/0). Committed; push pending.

## Previous task
Billion-context port (phases 1-2) on branch agent/a-billion-context-port: BC1-BC10 all done and committed.
Merged origin/main (b7cc952, delete-chat and sandbox work) into the branch; resolved docs/STATE.md by rewriting it.
DONE: PR #53 merged (c6cf6db); notes PR #54 merged (cf8e83d) on main. Dev deployed from main; healthz ok.
Browser check done (see NOTES, 2026-12-05): fold, unfold and the switch work on dev. Fixed app.js switch bug. Changes are uncommitted on branch agent/a-billion-context-browser.

## What was built (billion-context port)
- Refs m00001.. derived from transcript order (src/billion-context/refs.ts). Folds are Durable context edits (folds.ts, bc.fold).
- Tools: compress, decompress (writes bc.unfold), acp_status, search_context (tools.ts, search.ts, kernel tokenizer/stemmer ported).
- Automatic nudge per request at 60% / 85% of the chat's context limit (nudge.ts); never stored.
- Per-chat "Fold context" switch (default on). Off = compaction on. Fold and unfold lines in the transcript (public/billion-context-view.js). Credit with link in the page.
- Deferred: rules (acp_rule), protected ranges, kernel nudge prompts, block ops, cache report. See docs/BILLION-CONTEXT-PORT.md and NOTES.
- Live check: scripts/bc-live-check.mts (haiku 5.5, one real compress). Results in NOTES.

## How to run
- npm run typecheck && npm test. Single file: node --import tsx --test tests/<name>.test.ts
- Dev: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz returns ok.
- After every docker compose up on dev: docker network connect pi-ssh-test_lab pi-durable-web-portal-1 (else ssh tools fail with DNS error).

## Known / open
- Recall in the live check does not prove originals left the request; needs request-body capture.
- Not checked in a real browser (fold line and switch only checked served over HTTP).
- Refs for a fork whose parent later gains entries: not tested.
- Flake (not reproduced): tests/preflight.test.ts "repository manifest passes".

## Needs you
- Chat transcript cleanup method (no delete API in pi-durable 1.6.0).
- PROD_BIND default 0.0.0.0 (user m03033); set PROD_BIND=127.0.0.1 in deploy/production/.env to keep local.
- Outbound network for confined bash is kept (user decision, 2026-12-05).

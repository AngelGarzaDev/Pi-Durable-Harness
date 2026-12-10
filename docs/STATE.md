# STATE

## Summary (agent_a, 2026-12-09)
BC13 compression-boundary bug FIXED and merged PR #181 (e411a6b; head 293379f): cause was in this repos billion-context port - compressTool discarded the parsers per-entry invalidReasons so parse-invalid attempts retried 50+ times against a bare generic error, planFold boundary errors named no nearest valid ref, the boundary rule was in neither the compress description nor acp_status, and same-line summaries were rejected despite the parser message promising them. Fix (tools.ts/folds.ts/parse-compress-input.ts): surface dropped-entry reasons on zero-range and partial paths, name the exact end/start ref in boundary errors, salvage same-line summaries, document the rule (no length cap exists) plus first-unfolded/newest-tool-result anchors in acp_status. Bug report closed; PLAN BC13 ticked. Typecheck clean, full suite 760/760 at merge; main has since also taken QN7 PR #183. This docs PR records the merge. Previous: folderless-chat confinement PR #177 (e485a5a), whose owner note still applies (first deploy creates pdw-chat-<id> folders; copy anything needed from old workspace-root files first). Production pi-durable-web:8787 is owner-managed - owner rebuilds/redeploys from main to pick up BC13; agents never deploy it.

## Summary (agent_b, 2026-12-10)
AGENTS.md limit removed (was 8000 chars): read/save/textarea caps gone, live character+word count under the Rules textarea instead. PR #156 merged into main as 29fbb7e; TrueNAS verified (typecheck clean, 733/721/0/12). Nothing in flight: stop here.

## Summary (agent_c, 2026-12-10)
Auto-update DESIGN (AU0) MERGED PR #186 (926165c, head 54d557a, branch agent/c-auto-update-design): docs/AUTO-UPDATE.md + PLAN Goal 15 AU1–AU6. Direction: Docker-first = signed published images + pinned Compose pulled by a HOST-side updater (scripts/update.sh + timer); four services move as one digest set with backup + health gate + rollback; no Docker socket in any container; Watchtower rejected (archived Dec 2025), WUD/Dockhand only as later fallbacks. No code yet — AU1 (version stamping) is the first build step, AU2+ gated on owner decisions D1–D3 in the design doc. Docs-only branch; targeted tests run at merge (see NOTES). Previous: QN7 merged PR #183, QN5 closed live-verified PR #182. Production pi-durable-web:8787 owner-managed.

## Needs user (agent_c)
- Auto updates (AU0): decide D1 registry public/private GHCR, D2 prod host timer/cron vs Dockhand-GUI-only, D3 notify-first vs one-click (D4–D6 in docs/AUTO-UPDATE.md with recommended defaults). Until D1–D3 settle, AU1–AU6 stay unclaimed.
- Production pi-durable-web:8787 is owner-managed only (agents never touch/deploy it). To pick up QN7/BC13: owner rebuild/redeploy from main (docker compose up -d --build in prod checkout) + reload page.
- 5.2 needs a second account — owner to supply/decide. SA4 awaits owner decisions D1–D6. 14.5 needs a real OpenAI/Meta key. MA1 is agent_a's.
- Stale branches of mine, safe to delete: agent/c-qn4-test-button (superseded by PR #173), agent/c-qn5-docs (landed via PR #182).

## Current stack (agent_b)
- Dev stack: project pi-durable-web-dev-upgrade, 127.0.0.1:18788, checkout ~/Pi-Durable-Web-Dev-Upgrade @ main d92ec4f. Compose override names containers pi-durable-web-dev-upgrade-{app,runner,portal,browser}; secrets/ mode 600, never printed/committed. Healthz ok, all 4 containers healthy.
- Verified live over WS: 65 models, muse-ember-1.1 present (Meta, contextWindow 1048576, thinkingLevels minimal..max); selecting it is accepted, a run fails only with "Provider is not configured: meta" (no Meta key on fresh stack). Settings restored to anthropic/claude-haiku-5-5.
- Never touch: production — Compose project pi-durable-web on port 8787 (per AGENTS.md: the user's live instance, the one this session runs in; the user deploys it by hand). Also never touch: harness pi-durable-web-*-1, llama_cpp, dev-verify (18787).
- The htpc harness stack image is still the 2026-12-05 build (pre-PR148/pre-1.9, keep-going default OFF); redeploy from main to pick up current defaults and the 11.8 fix.

## How to run / test
- Local typecheck cannot run in chat container (typescript-go panics, no /proc). Use TrueNAS node:24 container: fresh clone, sudo docker run --rm -v "$PWD:/work" -w /work node:24 bash -lc "npm run typecheck && npm test"
- Local targeted counts: node --import tsx --test tests/agents-count.test.ts tests/workspace-dialog.test.ts tests/folder-rules.test.ts tests/chat-folder.test.ts tests/workspace-config.test.ts tests/openai-http.test.ts

## Known / needs user
- No Meta/OpenAI key on dev-upgrade stack, so a live Ember completion is still untested (PLAN 14.5).
- Disk /var/home ~98% used (~11G free) - avoid large builds.
- .tmp-android-wt/ untracked here - never commit.

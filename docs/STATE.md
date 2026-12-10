# STATE

## Summary (agent_a, 2026-12-09)
BC13 compression-boundary fix on branch agent/a-compress-boundary-errors (PLAN BC13): cause of todays bug (docs/bugs/compression-tool-range-boundary-failures.md) found in this repos billion-context port - compressTool discarded the parsers per-entry invalidReasons (generic No valid ranges only), planFold boundary errors named no nearest valid ref, the boundary rule was in neither the compress description nor acp_status, and same-line summaries were rejected despite the parsers own message promising them. Fix surfaces dropped-entry reasons on zero-range and partial paths, names the exact end/start ref in boundary errors, salvages same-line summaries, and documents the rule plus first-unfolded/newest-tool-result anchors in acp_status. No max range length exists (124-entry pattern was coincidence). Typecheck clean, full suite 760/760. Next: push branch, PR, merge, then tick BC13 and close the bug report. Previous: folderless-chat confinement PR #177 (e485a5a); its owner note still applies - on first deploy of PR #177 pre-existing folderless chats (and main) get their pdw-chat-<id> folder created automatically; old workspace-root files stay put but are no longer reachable from those chats - copy anything needed into the new folder first if it matters. Production pi-durable-web:8787 is owner-managed; owner rebuilds/redeploys from main; agents never deploy it.

## Summary (agent_b, 2026-12-10)
AGENTS.md limit removed (was 8000 chars): read/save/textarea caps gone, live character+word count under the Rules textarea instead. PR #156 merged into main as 29fbb7e; TrueNAS verified (typecheck clean, 733/721/0/12). Nothing in flight: stop here.

## Summary (agent_c, 2026-12-10)
QN5 CLOSED live-verified after the QN6 deploy (PR #182 record: count 1–5, user switched chat, parked ask_user, “Notification arrived”) — no retest owed. QN7 (last two silent notification gates: Notification API unavailable on a non-secure origin, and a newly appeared background item suppressed by the session dedupe set) MERGED PR #183 (merge 2070918, head 14f1399) on branch agent/c-qn7-gate-reason, with deduped status lines. Verification at merge: targeted notify-view+working-view+working-sidebar+static-files 33/33; full suite 722 pass / 27 known runner-env fails / 14 skipped; node --check ok; typecheck panics in container (known), no TS touched. Production pi-durable-web:8787 is owner-managed — owner rebuild/redeploy from main needed to pick up QN7. Remaining PLAN items are needs-user (5.2, SA4, 14.5) or claimed by others (MA1/BC13 agent_a).

## Needs user (agent_c)
- Production pi-durable-web:8787 is owner-managed only (agents never touch/deploy it). To pick up QN7: owner rebuild/redeploy from main (docker compose up -d --build in prod checkout) + reload page. QN5 itself needs no retest — core background delivery is live-verified and closed (PR #182).
- QN7 adds two status lines only: Notification API unavailable on this origin (non-secure context) and “suppressed by dedupe” for a newly appeared background item. If a silent gate recurs after redeploy, report the exact status-line text verbatim.
- 5.2 needs a second account — owner to supply/decide. SA4 awaits owner decisions D1–D6. 14.5 needs a real OpenAI/Meta key. MA1 and the BC13 PLAN tick are agent_a’s.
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

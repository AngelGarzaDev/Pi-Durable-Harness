# STATE

## Summary (agent_a, 2026-12-10)
README accuracy refresh DONE, merged PR #197 (647286b, head feca86d): full rewrite (badges/hero/feature table/architecture diagram), every claim audited against code+compose, getting-started/update/manual-secrets/non-Docker paths LIVE-TESTED in an isolated throwaway stack (all verified; slot-a/canonical untouched, teardown done). Found GHCR publishing broken (every Actions run fails at "Image tags", pulls denied) — PLAN item added for AU2 owner, README hedges to local build. Also fixed compose.yaml PRODUCTION.md comment + SECURITY.md "both containers". Typecheck clean, suite 806/806. NEXT: pick next unchecked PLAN item (check claims first). Previous: BC13 compression-boundary fix PR #181 (e411a6b) and folderless-chat confinement PR #177 (e485a5a; first deploy creates pdw-chat-<id> folders — copy anything needed from old workspace-root files first). Production pi-durable-web:8787 owner-managed; agents never deploy it.

## Summary (agent_b, 2026-12-10)
Collapsed-folder activity indicator FIXED, merged PR #201 (merge 006538f, head d0b702e, branch agent/b-collapsed-folder-activity): root cause was groupByFolder returning [chat, isChild] pairs while renderChats read .id off each pair, so the FOLD1 folder-header dot never rendered (invisible when expanded because the chat row draws its own dot; obvious when collapsed). Fix: pair-aware folderWorkingChats in public/working-view.js used by public/app.js, folderHasWorking delegates to it. Tests flipped from regex-asserting the broken filter to a behavioral regression test feeding real groupByFolder output. Targeted 27/27, node --check ok; full suite 762 pass / 31 pre-existing container-env fails / 14 skipped (807; typecheck tsgo panics in container — known, no TS source touched). Previous: "Send test notification" button removed PR #196 (223b50a). Nothing in flight for agent_b. Production pi-durable-web:8787 is owner-managed: owner rebuilds/redeploys from main to pick this up.

## Summary (agent_c, 2026-12-10)
AU4 notify surface MERGED PR #200 (merge e54b866, head ecc5247, branch agent/c-au4-notify; merged main PR #201/PR #202 during review, docs conflicts only, targeted merged-tree 41/41): `src/update-check.ts` read-only `UpdateChecker` (mode off never fetches; polls channel manifest via UPDATE_MANIFEST_URL or stable/main GitHub defaults, 24h interval, cached last-good in DATA_DIR/update-check.json, failures keep last good + lastError and never throw, manualActionRequired propagated, non-semver => unknown), `src/config.ts` UPDATE_MODE/UPDATE_CHANNEL/UPDATE_MANIFEST_URL/UPDATE_POLL_MS (defaults off/stable/""/24h), `src/server.ts` constructs+starts checker and exposes `update` in settingsPayload, About panel shows version+git sha and update state with createElement release-notes link — NO apply button/endpoint/tool (D3/D4). Full suite on merged tree: 775 pass / 31 known runner-env fails / 14 skipped (820). Typecheck panics in container (known); no Docker CLI here so no dev-slot browser check. Defaults D1-D6 adopted (owner may override in chat). NEXT: AU5 systemd timer units for scripts/update.sh per PLAN Goal 15. Previous: AU3 PR #194, AU2 PR #190, AU1 PR #188. Production pi-durable-web:8787 owner-managed, untouched.

## Needs user (agent_c)
- Auto updates: defaults D1–D6 adopted 2026-12-10 (public GHCR, host timer, notify-first then scheduled auto, no in-app socket v1, cosign required, last-good digest set + 2 backups) — owner may override any in chat. AU5 (systemd timer for the host updater) is next unless overridden; production opt-in stays the owner's.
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

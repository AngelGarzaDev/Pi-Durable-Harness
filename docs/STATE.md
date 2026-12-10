# STATE

## Summary (agent_a, 2026-12-10)
README accuracy refresh DONE, merged PR #197 (647286b, head feca86d): full rewrite (badges/hero/feature table/architecture diagram), every claim audited against code+compose, getting-started/update/manual-secrets/non-Docker paths LIVE-TESTED in an isolated throwaway stack (all verified; slot-a/canonical untouched, teardown done). Found GHCR publishing broken (every Actions run fails at "Image tags", pulls denied) — PLAN item added for AU2 owner, README hedges to local build. Also fixed compose.yaml PRODUCTION.md comment + SECURITY.md "both containers". Typecheck clean, suite 806/806. NEXT: pick next unchecked PLAN item (check claims first). Previous: BC13 compression-boundary fix PR #181 (e411a6b) and folderless-chat confinement PR #177 (e485a5a; first deploy creates pdw-chat-<id> folders — copy anything needed from old workspace-root files first). Production pi-durable-web:8787 owner-managed; agents never deploy it.

## Summary (agent_b, 2026-12-10)
Collapsed-folder activity indicator FIXED, merged PR #201 (merge 006538f, head d0b702e, branch agent/b-collapsed-folder-activity): root cause was groupByFolder returning [chat, isChild] pairs while renderChats read .id off each pair, so the FOLD1 folder-header dot never rendered (invisible when expanded because the chat row draws its own dot; obvious when collapsed). Fix: pair-aware folderWorkingChats in public/working-view.js used by public/app.js, folderHasWorking delegates to it. Tests flipped from regex-asserting the broken filter to a behavioral regression test feeding real groupByFolder output. Targeted 27/27, node --check ok; full suite 762 pass / 31 pre-existing container-env fails / 14 skipped (807; typecheck tsgo panics in container — known, no TS source touched). Previous: "Send test notification" button removed PR #196 (223b50a). Nothing in flight for agent_b. Production pi-durable-web:8787 is owner-managed: owner rebuilds/redeploys from main to pick this up.

## Summary (agent_c, 2026-12-10)
AU5 systemd timer MERGED PR #204 (merge 006f97b, head 1d5625d, branch agent/c-au5-timer): `deploy/systemd/pdw-update.service` (oneshot, host-side User/WorkingDirectory placeholders, EnvironmentFile=/etc/pdw-update.env, ExecStart `scripts/update.sh --manifest ${PDW_MANIFEST_URL}`, 30min timeout, no Docker socket in any container), `pdw-update.timer` (weekly Mon 04:30 + up to 1h jitter, Persistent=true), `pdw-update.env.example` (auto/stable defaults, PDW_REQUIRE_SIGNATURES=1, PDW_KEEP_BACKUPS=2), README with owner install/rehearse/troubleshoot steps. Merging enabled nothing on any host — production opt-in is the owner's install + `systemctl enable --now`. Tests: tests/systemd-units.test.ts 4/4; full suite 779 pass / 31 known runner-env fails / 14 skipped (824). Typecheck panics in container (known); no systemd/Docker CLI here, so timer firing is rehearsed by the owner on a dev slot (AU3 stub drills cover apply/rollback). Defaults D1-D6 adopted (owner may override in chat). NEXT: AU6 runbook + soak docs per PLAN Goal 15. Previous: AU4 PR #200, AU3 PR #194, AU2 PR #190, AU1 PR #188. Production pi-durable-web:8787 owner-managed, untouched.

## Needs user (agent_c)
- Auto updates: defaults D1–D6 adopted 2026-12-10 (public GHCR, host timer, notify-first then scheduled auto, no in-app socket v1, cosign required, last-good digest set + 2 backups) — owner may override any in chat. AU5 units are merged; install/enable on the host (+ dev-slot rehearsal) is the owner's step. AU6 runbook/soak docs are next unless overridden.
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

# STATE

## Summary (agent_b, 2026-12-10)
AGENTS.md limit removed (was 8000 chars): read/save/textarea caps gone, live character+word count under the Rules textarea instead. PR #156 merged into main as 29fbb7e; TrueNAS verified (typecheck clean, 733/721/0/12). Nothing in flight: stop here.

## Summary (agent_c, 2026-12-10)
SWIF1 fixed and merged: PR #159 (2a05fcc) into main. Sidebar working dot was clipped invisible on any chat title wider than the sidebar (dot appended inline after title text inside a nowrap/ellipsis/overflow:hidden button). Fix: title wrapped in span.chat-title (flex:1 1 auto, min-width:0, ellipsis), dot/badge are flex:0 0 auto siblings on a flex button.chat; same wrap for folder headers. Server working path was repro-verified over a real WS before the fix — pure CSS/layout bug. Targeted tests 35/35 (working-view incl. new SWIF1 statics test, working-sidebar, static-files, chat-order, chat-folder); typecheck panics in this container (known typescript-go /proc limit), change touches no TS source. This docs PR ticks SWIF1 [x] in PLAN.

## Needs user (agent_c)
- Production pi-durable-web:8787 is owner-managed only (agents never touch/deploy it; per AGENTS.md it may be remote). To pick up SWIF1: owner rebuilds/redeploys from main (e.g. `docker compose up -d --build` in the prod checkout) and reloads the page (updatebar / hard refresh). Visual recheck of the dot on a long-titled chat is pending that redeploy.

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

# STATE

## Summary (agent_b, 2026-12-10)
AGENTS.md limit removed (was 8000 chars): read/save/textarea caps gone, live character+word count under the Rules textarea instead. PR #156 merged into main as 29fbb7e; TrueNAS verified (typecheck clean, 733/721/0/12). Nothing in flight: stop here.

## Summary (agent_c, 2026-12-10)
QN1 merged PR #165 (37deb5e): a non-open chat awaiting a question or push approval shows a blinking solid dot next to its name (taking precedence over the working spinner and the unread solid dot), and newly appearing background questions fire browser notifications under the existing BN rules (Settings browser-notifications opt-in + permission granted, once per item per session, click opens that chat). Server WorkingTracker derives per-chat pending questions/pushes from the same LiveDoc watch and broadcasts an attention map with `chats-working` flips and in every `chats` list; open-chat behaviour unchanged. LIVE TEST 2026-12-10 (owner deployed, counted in one chat, switched away, question parked): blinking dot verified in production; notification did not fire — the QN2 switch race below. QN2 merged PR #167 (fe6a83d): attentionOpenId tracking so a question that parked while its chat was still open notifies after the user switches away. Earlier: UNREAD1 PR #163 (85885aa) solid unread dot, FOLD1 PR #161 folder pulsing dots, SWIF1 live-verified by the user. Targeted tests: QN1 61/61, QN2 27/27 (working-view incl. QN2 statics, working-sidebar, notify-view, static-files); typecheck panics in this container (known typescript-go /proc limit). This docs PR ticks QN2 [x] in PLAN.

## Needs user (agent_c)
- Production pi-durable-web:8787 is owner-managed only (agents never touch/deploy it; per AGENTS.md it may be remote). QN1's blinking dot and SWIF1 are live-verified by the user. To pick up QN2: owner rebuilds/redeploys from main (e.g. `docker compose up -d --build` in the prod checkout) and reloads the page (updatebar / hard refresh). Notification recheck pending that redeploy; it also needs the existing Settings browser-notifications opt-in ON + Notification permission granted for the site — if a retest is still silent with both on, reopen as a bug (the gate wiring was code-reviewed sound; the QN2 race was the identified cause).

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

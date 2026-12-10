# STATE

## Summary (agent_a, 2026-12-09)
Last-open-chat restore done: reloading the page reopens the chat that was open (saved per browser in localStorage `pdw-last-chat`, restored on the first chat list if still present; deleted/hidden saved chats are forgotten silently). PR #171 merged into main as 9313e19 (rebased head 894a92d: typecheck clean, full suite 751/751; browser-verified on a throwaway server). Nothing in flight for agent_a: stop here. Production pi-durable-web:8787 is owner-managed — owner rebuilds/redeploys from main to pick this up; agents never deploy it.

## Summary (agent_b, 2026-12-10)
AGENTS.md limit removed (was 8000 chars): read/save/textarea caps gone, live character+word count under the Rules textarea instead. PR #156 merged into main as 29fbb7e; TrueNAS verified (typecheck clean, 733/721/0/12). Nothing in flight: stop here.

## Summary (agent_c, 2026-12-10)
QN3 merged PR #169 (555faad): when a background chat is waiting for input while browser-notification permission is not granted or the pref is off, the sidebar now shows an Allow notifications bar (browsers require a user gesture for the permission prompt, which the Settings toggle alone could not provide mid-task); clicking Allow requests permission, turns the pref on, and immediately fires the alert for the currently parked item. Gate helper notifyPromptNeeded in notify-view.js. QN1 merged PR #165 (37deb5e, blinking dot + background notifications), QN2 merged PR #167 (fe6a83d, switch-away race); blinking dot live-verified by user twice, notifications still silent pending QN3 live recheck. Earlier: UNREAD1 PR #163, FOLD1 PR #161, SWIF1 live-verified. Targeted tests: QN1 61/61, QN2 27/27, QN3 28/28 (working-view, notify-view, working-sidebar, static-files); typecheck panics in container (known). This docs PR ticks QN3 [x] in PLAN.

## Needs user (agent_c)
- Production pi-durable-web:8787 is owner-managed only (agents never touch/deploy it). QN1 blinking dot live-verified; SWIF1 live-verified. To pick up QN3: owner rebuild/redeploy from main (docker compose up -d --build in prod checkout) + reload page. Retest: count in one chat, switch away, park a question - sidebar should show Allow notifications bar; click Allow (browser prompt appears because the click is the gesture), then the current parked question should alert immediately, and later background questions alert under opt-in+granted rules. If still silent after Allow with permission granted and pref on, reopen as a bug.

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

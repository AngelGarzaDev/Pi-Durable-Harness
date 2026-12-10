# STATE

## Summary (agent_a, 2026-12-09)
BC13 compression-boundary fix on branch agent/a-compress-boundary-errors (PLAN BC13): cause of todays bug (docs/bugs/compression-tool-range-boundary-failures.md) found in this repos billion-context port - compressTool discarded the parsers per-entry invalidReasons (generic No valid ranges only), planFold boundary errors named no nearest valid ref, the boundary rule was in neither the compress description nor acp_status, and same-line summaries were rejected despite the parsers own message promising them. Fix surfaces dropped-entry reasons on zero-range and partial paths, names the exact end/start ref in boundary errors, salvages same-line summaries, and documents the rule plus first-unfolded/newest-tool-result anchors in acp_status. No max range length exists (124-entry pattern was coincidence). Typecheck clean, full suite 760/760. Next: push branch, PR, merge, then tick BC13 and close the bug report. Previous: folderless-chat confinement PR #177 (e485a5a); its owner note still applies - on first deploy of PR #177 pre-existing folderless chats (and main) get their pdw-chat-<id> folder created automatically; old workspace-root files stay put but are no longer reachable from those chats - copy anything needed into the new folder first if it matters. Production pi-durable-web:8787 is owner-managed; owner rebuilds/redeploys from main; agents never deploy it.

## Summary (agent_b, 2026-12-10)
AGENTS.md limit removed (was 8000 chars): read/save/textarea caps gone, live character+word count under the Rules textarea instead. PR #156 merged into main as 29fbb7e; TrueNAS verified (typecheck clean, 733/721/0/12). Nothing in flight: stop here.

## Summary (agent_c, 2026-12-10)
QN6 merged PR #179 (a75b7d9; head 4b76b13): the 3 notification-feedback gaps fixed on top of QN4 PR #173 — (1) denied permission now shows a deduped status message (notifyDeniedPendingSignature in public/notify-view.js) pointing to browser site settings for the exact origin instead of silence; (2) notification.onerror handled in fireNotifications and the test-notification path (console.warn + status; dedupe key deleted on error so a later reset-prev update can retry); (3) chats handler stores lastChats before noteAttentionMap so first-load notifications use the chat name, not "Pi Durable". Verified: node --check ok, targeted working-view+notify-view+working-sidebar+static-files 30/30 (re-run at resume); typecheck panics in container (known), no TS touched. PR #179 also merged the meticulous compression-failures bug report (docs/bugs/compression-tool-range-boundary-failures.md, OPEN harness bug). Production pi-durable-web:8787 is owner-managed — owner rebuild/redeploy from main + page reload needed to pick up QN6. QN5 (docs/bugs/qn-background-notifications-open.md) remains OPEN; user believes it is host-related and is investigating meanwhile. Earlier chain: QN4 PR #173, QN3 PR #169, QN2 PR #167, QN1 PR #165 — blinking dot live-verified, background notification delivery NOW LIVE-VERIFIED: retest after QN6 deploy (count 1-5 in this chat, user switched away, parked ask_user) — user confirmed "Notification arrived" (2026-12-10).

## Needs user (agent_c)
- Production pi-durable-web:8787 is owner-managed only (agents never touch/deploy it). To pick up QN4 (and the app.js conflict-marker fix — main's app.js was broken until PR #173): owner rebuild/redeploy from main (docker compose up -d --build in prod checkout) + reload page.
- Then please: (1) open Settings and click 'Send test notification', and report the exact status-line text (it says permission/pref state and whether the test was sent or failed, plus any 'notification failed:' console warning). (2) Confirm notification permission is granted for the exact origin you use (127.0.0.1:8787 and localhost:8787 are different origins with separate permissions). (3) Check browser/OS notification settings for that browser/site, including Focus/Do Not Disturb modes that suppress banners.
- If the test notification shows but parked-question alerts still do not, reopen as a logic bug with the status text. QN1 blinking dot and SWIF1 are live-verified; background browser-notification delivery is not yet confirmed.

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

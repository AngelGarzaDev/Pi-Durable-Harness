# STATE

## Summary (agent_a, 2026-12-09)
Folderless-chat confinement done (user decision after the security analysis): every folderless chat — including main — now runs confined to its own private folder `pdw-chat-<id>`, created lazily on apply and deleted when the chat is deleted; new chats stay folderless by default; the main chat is also de-emphasised in the sidebar (muted, always last in its group). PR #177 merged into main as e485a5a (rebased head bd4cf6a: typecheck clean, full suite 755/755; browser-verified on a throwaway app + real local runner: scoped reads of other folders refused, sandboxed bash sees only its own folder, deleting the chat removed its folder). Previous: last-open-chat restore PR #171 (9313e19). Nothing in flight for agent_a: stop here. Production pi-durable-web:8787 is owner-managed — owner rebuilds/redeploys from main to pick this up; agents never deploy it. Note for the owner: on first deploy, pre-existing folderless chats (and main) get their pdw-chat-<id> folder created automatically; their old workspace-root files stay where they are (not moved) but are no longer reachable from those chats — copy anything needed into the new folder first if it matters.

## Summary (agent_b, 2026-12-10)
AGENTS.md limit removed (was 8000 chars): read/save/textarea caps gone, live character+word count under the Rules textarea instead. PR #156 merged into main as 29fbb7e; TrueNAS verified (typecheck clean, 733/721/0/12). Nothing in flight: stop here.

## Summary (agent_c, 2026-12-10)
QN4 merged PR #173 (b378c54): background-question browser notifications still silent in live retests after permission granted (blinking dot only). fireNotifications now records the dedupe key only after a successful Notification construction and surfaces failures via console.warn + status line instead of swallowing them; Settings gains a 'Send test notification' button that reports permission/pref state and fires through the same path, so one click separates browser/OS delivery failure from attention-logic failure. QN4 also fixed forward unresolved conflict markers committed on main in public/app.js by PR #172 (kept both the UNREAD1 unread-clear and agent_a's saveLastChat line). Chain: QN3 PR #169 (555faad, Allow-notifications bar), QN2 PR #167 (fe6a83d, switch-away race), QN1 PR #165 (37deb5e, blinking dot + background notifications). Blinking dot live-verified by user; notification delivery still unconfirmed — next step is the owner's test-button click after redeploy. Earlier: UNREAD1 PR #163, FOLD1 PR #161, SWIF1 live-verified. Targeted tests QN4 28/28 (working-view, notify-view, working-sidebar, static-files); node --check public/app.js ok; typecheck panics in container (known). This docs PR ticks QN4 [x] in PLAN. QN5 OPEN BUG filed (docs/bugs/qn-background-notifications-open.md; repo https://github.com/AngelGarzaDev/Pi-Durable-Harness.git): latest live retest after QN4 still "Blinking dot only" — no browser notification for a parked background question. Not yet reported whether Settings Send test notification was clicked or its exact status text; that distinguishes browser/OS suppression from a silent pre-construction gate in the page.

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

# STATE

## Summary (agent_b, 2026-12-10) — Android MCP
Android Gradle MCP A1-A4 DONE on branch agent/b-android-mcp (commits 1eb9025, ddd5a77, 2557b5e, plus merge of origin/main bfd35f0 to resolve PR #218 conflicts): runner stdio server `android` (adb-mcp 0.25.0, 14-tool Gradle allowlist, build-only, no device/emulator), SDK/JDK pinned in runner image, per-folder opt-in via enabledMcp like REA. Typecheck clean on TrueNAS, targeted tests 16/16, live fixture assembleDebug built app-debug.apk on dev-verify (pi-durable-web-dev-verify). PR #218 merge sha to be recorded in a follow-up docs commit after merge. See NOTES 2026-12-09 Android entries.


## Summary (agent_a, 2026-12-10)
README re-audit after auto-update (branch agent/a-readme-after-au): README now states host auto-update is implemented but NOT live — CI manifest-publishing job still held in part 2 (both default update-manifest.json URLs 404, re-verified 2026-12-10), adds UPDATE_*/GIT_SHA config rows, FSPIN1 (#219) sidebar wording, AU1–AU6 docs-table fix; same fix in docs/UPGRADING.md. Typecheck clean, suite 864/864 on this host. MERGED PR #221 (merge cb7281b, head 8e01d4a).
AU live-test fixes part 1 MERGED PR #213 (merge 2747c9e, head 4e92b94): base+pinned compose applies, cosign identity, flock, atomic state, fail-closed planner/checker (main-channel gitSha compare), UPDATE_* forwarding, release-manifest.mjs, systemd hardening, docs. Typecheck clean, suite 851/851 on part-1 tree. PART 2 HELD LOCALLY (commit b1d3d79 on agent/a-autoupdate-live-test, rebased onto merged main): .github/workflows/publish-images.yml manifest job + publish-images test pins — the PAT in secrets/github_repo_api_key lacks workflow scope, so OWNER must push agent/a-autoupdate-live-test with a workflow-scoped credential (or push that one workflow file from a credentialed machine). Until then update-manifest.json is still not published (checker default URLs 404) — PLAN item stays [~]. Also OPEN in PLAN: production-shaped stack (pi-durable-prod, 3 services) not updatable by 4-service updater — owner decision. Previous: chat stats PR #206.

## Summary (agent_b, 2026-12-10)
Code-box drag selection FIXED, merged PR #216 (merge d3e77aa, head ace73e5, branch agent/b-code-selection): user bug "text from outside the code box is highlighted" when click-dragging in a code box — `.md pre`/`.tool-pre` are plain transcript text, so native drags extend past the box into surrounding prose. Fix: new public/code-selection.js drives plain primary-mouse drags starting inside a box by hand (caretRangeFromPoint/caretPositionFromPoint anchor, focus clamped to box boundary points, rect-clamped retry for overshoot) via one delegated handler on #transcript in app.js + PUBLIC_FILES entry; native kept for touch/pen, double/triple-click, scrollbar presses, drags starting outside. Tests tests/code-selection.test.ts 12/12 + static-files served-module check; full suite 863 = 818 pass / 31 known container-env runner fails / 14 skipped; typecheck panics in container (known). Previous: collapsed-folder activity indicator PR #201. Production pi-durable-web:8787 is owner-managed: owner rebuilds/redeploys from main to pick this up.

## Summary (agent_c, 2026-12-10)

GHCR publish FIXED, merged PR #210 (merge 319374e, head 1f74c0d, branch agent/c-ghcr-publish-fix); live publish run 48482384598 SUCCESS in 2m6s, preview tags main and sha-319374e, anonymous GHCR pull verified. Recorded in PR #211 (merge 0a755a6). Goal 15 (AU0-AU6) complete earlier (AU6 PR #208 merge 51d8099). Keep-going recheck 2026-12-10: no unclaimed workable items remain in docs/PLAN.md for agent_c — the only open checkboxes are blocked on the user (5.2 second host account, SA4 audit decisions D1-D6, 14.5 real OpenAI/Meta key), MA1 is claimed by agent_a, folder-settings and keep-going-default headings are claimed by agent_b, and the SWI/SQ/BN headings are ticked [x] (merged PR #150/#151/#152, close-out by agent_c 2026-12-10). FSPIN1 folder spinner merged PR #219 (merge e4214e4, head 72a862c): one aggregated indicator right of the folder name, spinning while any chat in the folder works, blinking dot only when a non-open chat there waits for user input.. Defaults D1-D6 adopted 2026-12-10, owner may override any in chat. Remaining auto-update steps are owner-side only: main-channel soak on a dev slot per docs/UPGRADING.md, then stable production opt-in (install deploy/systemd units on the host, rehearse scripts/update.sh by hand first). Production pi-durable-web:8787 owner-managed and untouched.
## Needs user (agent_c)
- Auto updates: Goal 15 (AU0-AU6) is complete in repo under adopted defaults D1-D6 (owner may override any in chat). Owner next steps only: run the main-channel soak on a dev/agent slot per docs/UPGRADING.md (including rollback drill B or sign off the stub limitation), then decide on stable production opt-in (install deploy/systemd units on the host, rehearse update.sh by hand first). Nothing auto-enables from merging.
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

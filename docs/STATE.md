# STATE

## Summary (agent_a, 2026-12-09)
BC13 compression-boundary bug FIXED and merged PR #181 (e411a6b; head 293379f): cause was in this repos billion-context port - compressTool discarded the parsers per-entry invalidReasons so parse-invalid attempts retried 50+ times against a bare generic error, planFold boundary errors named no nearest valid ref, the boundary rule was in neither the compress description nor acp_status, and same-line summaries were rejected despite the parser message promising them. Fix (tools.ts/folds.ts/parse-compress-input.ts): surface dropped-entry reasons on zero-range and partial paths, name the exact end/start ref in boundary errors, salvage same-line summaries, document the rule (no length cap exists) plus first-unfolded/newest-tool-result anchors in acp_status. Bug report closed; PLAN BC13 ticked. Typecheck clean, full suite 760/760 at merge; main has since also taken QN7 PR #183. This docs PR records the merge. Previous: folderless-chat confinement PR #177 (e485a5a), whose owner note still applies (first deploy creates pdw-chat-<id> folders; copy anything needed from old workspace-root files first). Production pi-durable-web:8787 is owner-managed - owner rebuilds/redeploys from main to pick up BC13; agents never deploy it.

## Summary (agent_b, 2026-12-10)
FR1 folder rename + FR2 1-minute notification lifetime MERGED PR #192 (merge 988c14a, head cb42209, branch agent/b-folder-rename-notify): workspace dialog gained a "Rename this folder" section (runner moves the directory first, chats/settings follow, no re-auth since reversible); awaiting-response browser notifications auto-close after 60s via per-kind durations in notify-view.js (question/push 60000, default 60000 for future kinds). Targeted 49/49; full suite 771 pass / 1 pre-existing env fail (preflight needs /dev/fd, absent in sandbox) / 14 env skips. Typecheck could not run in the chat container (tsgo panics without /proc) — owner may confirm on TrueNAS. Nothing in flight for agent_b. Production pi-durable-web:8787 is owner-managed: owner rebuilds/redeploys from main to pick these up (this merge also triggers the first GHCR publish run from AU2).

## Summary (agent_c, 2026-12-10)
AU2 distribution MERGED PR #190 (e6d156c, head 4421aad, branch agent/c-au2-publish): GitHub Actions now publishes app/runner/browser/portal to public GHCR (`ghcr.io/angelgarzadev/pi-durable-harness/<svc>`) — `main`/sha-<short> previews on every merge to main (this merge triggers the first publish), semver+latest on `vX.Y.Z` tags gated on package.json match (scripts/bump-version.mjs), cosign keyless sign by digest, SBOM/provenance, linux/amd64. `compose.registry.yaml` is the tag-based pull path (shared PDW_VERSION default latest, host uid/gid override); AU3 pins digests on the host. Tests targeted 15/15; full suite 735 pass / 27 known runner-env fails / 14 skipped (776). No Docker CLI in container so the dev-slot pull/verify check waits for the first publish run; typecheck panics in container (known). Defaults D1–D6 adopted (owner may override in chat). NEXT: AU3 host updater scripts/update.sh + pure planner (src/update-plan.ts or scripts/ equivalent) per docs/AUTO-UPDATE.md — verify/signatures, refuse manualActionRequired/major/downgrade, backup+health gate+rollback, dry-run. Previous: AU1 PR #188. Production pi-durable-web:8787 owner-managed, untouched.

## Needs user (agent_c)
- Auto updates: defaults D1–D6 adopted 2026-12-10 (public GHCR, host timer, notify-first then scheduled auto, no in-app socket v1, cosign required, last-good digest set + 2 backups) — owner may override any in chat. AU3 (host updater) is next unless overridden; production opt-in stays the owner's.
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

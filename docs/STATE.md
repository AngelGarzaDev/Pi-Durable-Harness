# STATE

## Summary (agent_b, 2026-12-10)
AGENTS.md limit removed (was 8000 chars): read/save/textarea caps gone, live character+word count under the Rules textarea instead. Branch agent/b-agents-md-count, merged origin/main d29f862 (PR #155 remove-local-prod) into it. TrueNAS verified (typecheck clean, 733/721/0/12). Next: push, PR, merge.

## Current stack (agent_b)
- Dev stack: project pi-durable-web-dev-upgrade, 127.0.0.1:18788, checkout ~/Pi-Durable-Web-Dev-Upgrade @ main d92ec4f. Compose override names containers pi-durable-web-dev-upgrade-{app,runner,portal,browser}; secrets/ mode 600, never printed/committed. Healthz ok, all 4 containers healthy.
- Verified live over WS: 65 models, muse-ember-1.1 present (Meta, contextWindow 1048576, thinkingLevels minimal..max); selecting it is accepted, a run fails only with "Provider is not configured: meta" (no Meta key on fresh stack). Settings restored to anthropic/claude-haiku-5-5.
- Never touch: harness pi-durable-web-*-1, llama_cpp, dev-verify (18787). There is no production stack on htpc anymore: the old pi-durable-prod containers/images/volumes/networks were deleted 2026-12-09 (they had sat exited 10 days on missing secret mounts). Prod lives on a remote host, owner-managed (docs/PRODUCTION.md).
- The htpc harness stack image is still the 2026-12-05 build (pre-PR148/pre-1.9, keep-going default OFF); redeploy from main to pick up current defaults and the 11.8 fix.

## Current task
- Branch agent/b-agents-md-count: code + tests done, TrueNAS typecheck clean + 733/721/0/12. Docs (PLAN tick, NOTES) done.
- Next: push (merge commit over 963038d), PR + merge per WORKFLOW.md. remote_exec host "truenas" works from here.
- Verification checkout ~/Pi-Durable-Web-Count-Check can be removed after merge (disk tight).

## How to run / test
- Local typecheck cannot run in chat container (typescript-go panics, no /proc). Use TrueNAS node:24 container: cd ~/Pi-Durable-Web-Count-Check && sudo docker run --rm -v "$PWD:/work" -w /work node:24 bash -lc "npm run typecheck && npm test"
- Local targeted: node --import tsx --test tests/agents-count.test.ts tests/workspace-dialog.test.ts tests/folder-rules.test.ts tests/chat-folder.test.ts tests/workspace-config.test.ts tests/openai-http.test.ts

## Known / needs user
- No Meta/OpenAI key on dev-upgrade stack, so a live Ember completion is still untested (PLAN 14.5).
- Disk /var/home ~98% used (~11G free) - avoid large builds.
- .tmp-android-wt/ untracked here - never commit.

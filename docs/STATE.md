# STATE

## Summary (agent_b, 2026-12-10)
AGENTS.md limit removed (was 8000 chars): read/save/textarea caps gone, live character+word count under the Rules textarea instead. Branch agent/b-agents-md-count (from agent/b-pi-upgrade-record, which was never pushed — its record commit is in this branch's history, so the final PR carries both). Not yet pushed/PR'd.

## Current task
- Branch agent/b-agents-md-count: code + tests done, targeted 58/58 pass, full suite here 688 pass / 27 pre-existing runner-env fails (same as clean tree, see NOTES). Docs (PLAN tick, NOTES) done.
- Next: commit, push branch, run typecheck + full tests in node:24 on TrueNAS (~/Pi-Durable-Web-Dev-Upgrade checkout pattern: sudo docker run --rm -v "$PWD:/work" -w /work node:24 bash -lc "npm run typecheck && npm test"), then PR + merge per WORKFLOW.md. remote_exec host "truenas" works from here.
- Never touch: harness pi-durable-web-*-1, prod, llama_cpp, dev-verify (18787), dev-upgrade stack (18788).

## How to run / test
- Local typecheck cannot run in chat container (typescript-go panics, no /proc). Use TrueNAS node:24 container as above.
- Local targeted: node --import tsx --test tests/agents-count.test.ts tests/workspace-dialog.test.ts tests/folder-rules.test.ts tests/chat-folder.test.ts tests/workspace-config.test.ts tests/openai-http.test.ts

## Known / needs user
- No Meta/OpenAI key on dev-upgrade stack, so a live Ember completion is still untested (PLAN 14.5).
- Disk /var/home ~98% used (~11G free) - avoid large builds.
- .tmp-android-wt/ untracked here - never commit.

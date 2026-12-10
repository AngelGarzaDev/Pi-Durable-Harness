# PLAN

## REA allowlist prune (agent_b, branch agent/b-rea-allowlist)
- [x] agent_b agent/b-rea-allowlist RL1 DONE 2026-12-08: dropped CLI-only `analyze`/`capabilities` (16→14, both inert — not advertised by `rea mcp` tools/list). Files: src/rea.ts, tests/rea.test.ts, docs/DESIGN.md, docs/NOTES.md. Verify: tools/list intersection 14/14, typecheck clean, `npm test` 691 tests 688 pass 0 fail 3 skipped.

## REA: JS/Electron analysis (agent_b, branch agent/b-rea-js)
- [x] agent_b agent/b-rea-js R1+R2 DONE 2026-12-08: Phases 1-2 code+tests+docs done, suite 688 pass. R0 Phase 0 spike DONE 2026-12-08: rea-agents@7.0.0 installs (229 MB), 274 MCP tools all fit 64-char limit, CLI analyze-javascript-application on tiny Electron fixture exit 0 14 KB summary Evidence. R1 Phase 1: src/rea.ts (reserved runner stdio server, 16-tool JS allowlist, timeout), src/mcp.ts + runner timeout plumbing, Dockerfile runner npm -g rea-agents@7.0.0 into /usr/local, harness wiring, tests. R2 Phase 2: AGENTS guidance + evidence_id transcript rendering + README/DESIGN docs. Verify: npm run typecheck + npm test, dev stack pi-durable-web-dev-verify healthz.


## Discovery: browser-test temp dir (agent_b, branch agent/b-browser-test-tmpdir)
- [x] agent_b agent/b-browser-test-tmpdir BT1 DONE 2026-12-06: tests/runner-browser.test.ts fake binary now in an exec-probed temp dir (fallback under repo, cleaned up via t.after) instead of always /tmp (noexec on this host). Suite now fully green. Files: tests/runner-browser.test.ts, docs/PLAN.md, docs/STATE.md, docs/NOTES.md. Verify: `npm run typecheck && npm test`.

## Discovery: typecheck the runner (agent_b, branch agent/b-runner-typecheck)
- [x] agent_b agent/b-runner-typecheck RT1 DONE 2026-12-06: tsconfig.runner.json added, `npm run typecheck` runs it, runner/confine.ts `.ts` import normalized to `.js` (the only typecheck error in runner/; BW6's missing-import class now fails typecheck). Tests tests/runner-typecheck.test.ts (3). Suite 687 tests, 682 pass, 2 pre-existing runner-browser fails (same on clean main), 3 skipped. RT1 (original): runner/ is outside tsconfig.json (BW6 tmpdir crash shipped because of it; docs/IDEAS.md). Add tsconfig.runner.json, run it from `npm run typecheck`, fix the one `.ts` import in runner/confine.ts. Files: tsconfig.runner.json (new), package.json, runner/confine.ts, tests/runner-typecheck.test.ts, docs/PLAN.md, docs/STATE.md, docs/NOTES.md. Verify: `npm run typecheck && npm test`.


## Browser in its own container (agent_b, 2026-12-09, branch agent/b-browser-container) [x] agent_b agent/b-browser-container — DONE: MERGED PR #144 (ae2ff5f), record PR #145, ca-certificates fix PR #146 (f404597); B5 live dev-verify DONE 2026-12-09 (confined open/screenshot/close + two-chat isolation, see NOTES)
Goal: move Chrome/agent-browser out of the runner into a dedicated compose service so confined chats can use the browser tool; runner becomes an HTTP client. Decision (b) 2026-12-05 (orchestrator-only) is superseded once this lands: browser needs only the folder Browser switch.
- [x] B1 New browser service: Dockerfile target browser (pinned agent-browser 0.43.0 + Chrome for Testing 158.0.8127.107 moved out of runner), browser/server.ts wrapper reusing runner/browser.ts guards/runBrowser, compose.yaml + deploy/production/compose.yaml service on internal browser-net + egress, browser_token secret (scripts/setup-secrets.sh), image/endpoint tests. Files: Dockerfile, browser/server.ts, compose.yaml, deploy/production/compose.yaml, scripts/setup-secrets.sh, tests/browser-container.test.ts. Verify: docker build browser target, endpoint guards tests, typecheck.
- [x] B2 Runner becomes HTTP client: runner/server.ts /v1/browser validates + forwards to BROWSER_URL, writes screenshot/pdf artifact bytes returned into scopeBase (traversal/insideWorkspace checks), upload bytes staged runner->browser; remove Chrome install from runner Dockerfile stage. Files: runner/server.ts, Dockerfile. Verify: tests/runner-browser.test.ts (client), typecheck.
- [x] B3 Drop orchestrator gate: src/server.ts browserOn = browser only; src/browser.ts off message; public/index.html tooltip/label; flip tests. Files: src/server.ts, src/browser.ts, public/index.html, tests/browser.test.ts, tests/workspace-config.test.ts. Verify: typecheck + npm test.
- [x] B4 Hardening: delete per-chat HOME on close in runBrowser; wrapper revalidates allowlist; NOTES residual (in-page redirects not rechecked). Files: runner/browser.ts, browser/server.ts, docs/NOTES.md. Verify: tests/runner-browser.test.ts close-cleanup test.
- [x] B5 Full suite + dev-verify stack deploy (project pi-durable-web-dev-verify, never harness/prod), live confined-chat check (example.com screenshot + two-chat isolation), docs (README, UPGRADING, DESIGN, NOTES, STATE), PLAN ticks, PR+merge per WORKFLOW.md. Verify: npm run typecheck && npm test, healthz ok on dev stack. DONE 2026-12-09: suite 700 tests 697 pass 0 fail 3 skipped; dev-verify redeployed to f404597 (PR #146 ca-certificates fix — first build failed curl 77, browser image lacked ca-certificates); confined screenshot landed in /workspace/browsertest/, two chats isolated, HOMEs empty after close; PR #144/#145/#146 merged per WORKFLOW.md.

Goals 1–3 verified complete (2026-12-05, agent_b): tests in tests/notice.test.ts, tests/steer.test.ts, tests/review.test.ts. Live checks logged in docs/NOTES.md.

## Goal 1: turn-limit notice (tests first)
- [x] 1.0 Add `npm test` (node:test) and a test script; keep typecheck passing.
- [x] 1.1 Server: when a submission ends `unanswered` with reason `turn_limit`, send a message to the browser. Test with a mock.
- [x] 1.2 UI: show a notice in the transcript ("Stopped after N tool rounds. Raise Max tool rounds in settings to continue."). Test the render function.
- [x] 1.3 (cause found; prompt rule added, live verification pending in 1.4) Investigate the old ENOENT read error; record cause in NOTES.md.
- [x] 1.4 Live check with claude-haiku-5-5 at 100000 tokens, using docs/templates if large text is needed. Log in NOTES.md.

## Goal 2: steer timing
- [x] 2.1 Test: steer sent during a multi-step run is recorded and acknowledged (mock or haiku live check). Added 2026-11-28 as tests/steer.test.ts (faux model, run parked on ask_user); the earlier tick was made without a test.
- [x] 2.2 UI tooltip and docs/NOTES.md: steer joins after the current tool step.

## Goal 3: review tasks (design in docs/DESIGN.md "Plan: review tasks")
- [x] 3.1 Per-chat review setting (off by default), stored in settings.json under "reviews" (NOTES 2026-11-22).
- [x] 3.4 Per-chat reviewer model (default same as chat), dropdown #reviewer; parser fix; sonnet arithmetic check (NOTES 2026-11-22).
- [x] 3.2 Reviewer task via onYield hook, same model default, one retry max. Hook tests in tests/review.test.ts.
- [x] 3.3 Transcript entry for review result; live check with haiku at 100000 tokens (NOTES: PASS, FAIL+retry, one miss).

Done rule: tests, `npm run typecheck && npm test`, docs, commit.

## Goal 4: production readiness and public release (started 2026-11-22)
Source: independent read-only review (findings numbered as in that review; full text in docs/REVIEW-2026-11-22.md).
- [x] 4.1 App HTTP/WS hardening: Origin check on WebSocket (F1), login attempt reserved before body read and map pruned (F9), 413 on big login body (F14), cookie Max-Age and optional Secure via SECURE_COOKIES (F5/F6), security headers (F12), static allowlist (F13), generic client errors with ids (F11), WS maxPayload + content cap (F8), settings type checks (F21), logout as POST (F22). Pure helpers in src/guard.ts with tests.
- [x] 4.2 Runner hardening: shared bearer token file for app->runner (F2), reject non-string paths (F4), dangling-symlink check via lstat (F3), body cap (F16), Object.hasOwn on methods (F17), guard in runner/guard.ts with tests. remote-env sends the token and a 30 s timeout (F19).
- [x] 4.3 Process: unhandled rejection logging and close-handler catch (F7), graceful shutdown with client close and timeout (F18), paginate chat list and applyToAll past 200 (F10).
- [x] 4.4 Packaging: prod-only install in Docker (F20), drop unused React/Vite, tsx as runtime dep, license field AGPL-3.0-or-later, fix `start` script, compose runner_token secret.
- [x] 4.5 Repo hygiene: sanitize host paths/IPs/hostnames from docs and scripts, move root PLAN.md to docs/DESIGN.md, rewrite git author on history, scan full history for secrets, README (quick start, unsafe defaults noted), SECURITY.md, .gitignore.
- [x] 4.6 Verify: typecheck, npm test, docker compose up --build, healthz, curl login and WS smoke (done 2026-11-22: login 200/401, cookie gate 302, WS good origin opens, evil origin rejected), no secrets in `git ls-files` or history (done by grep scan).

## Goal 5: documentation audit
- [x] 5.1 Every progress item has a NOTES entry, PLAN tick and STATE update (2026-11-22).
- [ ] 5.2 Second real host user check (needs a second account; not possible on this host).

## Goal 6: ask the user a question (started 2026-11-22)
User request: the harness presents a question; the user clicks an answer or types their own.
- [x] 6.1 `ask_user` tool (src/ask.ts): parks on the `app.answer` signal, keyed by a memoized id; answer or timeout (24 h) on wake. Tests in tests/ask.test.ts (end to end with the faux provider: park, deliver, model gets answer, second delivery refused).
- [x] 6.2 Server: pendingQuestions() in every view; WS `answer` message checked against the open chat's questions, then harness.signal; `answer-result` reply. Test in tests/http.test.ts.
- [x] 6.3 Browser: question cards above the transcript (option buttons, own-answer field, Enter to send), public/ask-view.js helpers.
- [x] 6.4 Live check with claude-haiku-5-5 at 100000 tokens (one question, click an option). Log cost in NOTES.md. Done via a WS script (not the browser UI): question seen, option Red sent, answer-result ok, model replied "You chose Red.". Three runs, about 3 short haiku calls each.
- [x] 6.5 Deploy: docker compose up -d --build, healthz ok.

## Goal 7: browser-entered Anthropic key (started 2026-11-22)
User decision (m00454): allow a key entered in the browser. Reuse pi-ai's CredentialStore and api_key login flow, as Pi does.
Storage: DATA_DIR/credentials.json, mode 600, owner the app user, inside the app-data volume. Stored key wins over the Docker secret; logout falls back to the secret.
- [x] 7.1 File-backed CredentialStore (src/credentials.ts) passed to createModels; pi-ai api_key login run with a browser prompt. Tests: store round trip, file mode 600, stored key used by resolve, logout falls back.
- [x] 7.2 WS messages `auth-status` (never returns the key, only "stored"/"secret"/"none" and last 4 chars), `auth-set` (validates sk-ant- prefix and length only; no live call, so setting a key costs nothing), `auth-clear`. Tests in tests/http.test.ts.
- [x] 7.3 Browser: settings panel shows key source, password field to enter/replace key, clear button.
- [x] 7.4 Docs: docs/NOTES.md decision (plaintext in volume vs encrypted), docs/PRODUCTION.md note; verify in dev.

## Goal 8: MCP servers (started 2026-11-22)
Architecture follows Pi: client library @earendil-works/pi-mcp@1.6.0 (pinned exact, same as pi-durable; deps: cross-spawn only). Config format like Pi's mcp.json (mcpServers map, command/args/env/cwd or url/headers). Stdio servers run in the RUNNER (no credentials, workspace only). HTTP servers run in the APP (needs internet). Tool names mcp__<server>__<tool>.
- [x] 8.1 Add pi-mcp dependency; config file DATA_DIR/mcp.json with validation (names [A-Za-z0-9_-], no duplicate names, exactly one of command/url). Tests for validation.
- [x] 8.2 Runner endpoints: POST /mcp/start, /mcp/stop, GET /mcp/tools, POST /mcp/call (bearer-protected, body capped), stdio via StdioTransport. Tests in tests/runner-mcp.test.ts with a tiny stdio MCP fixture server.
- [x] 8.3 App: HTTP servers via StreamableHttpTransport; tool adapter to pi-durable tool registry (exposure direct|hidden; deferred and codemode not in first pass). Tests with an in-process HTTP fixture.
- [x] 8.4 WS messages `mcp-list`, `mcp-add`, `mcp-remove`, `mcp-reconnect` with status (state, tool count, error). Browser panel to list/add/remove.
- [x] 8.5 Live check: one stdio fixture server (no internet needed) then a haiku call that uses its tool (dev only, haiku-5-5, 100000 limit). Log in NOTES.md.
- [x] 8.6 Not in first pass (record in NOTES): OAuth for remote servers, deferred/codemode exposure, project-level config, /login-style MCP sign-in.

## Goal 9: Single source for workspace rules (started 2026-11-23, user decision m01778: option 1)
Rules for a folder = its AGENTS.md file only. Remove the workspace-instructions box/store and the "Load AGENTS.md" copy buttons.
Chat box stays for per-chat notes. Model gets: AGENTS.md text, then chat text.
- [x] 9.1 src/folder-rules.ts: FolderRules (last-read text per folder, refresh() re-reads AGENTS.md, one-time migration of legacy workspace-instructions.json text into AGENTS.md). Tests: tests/folder-rules.test.ts (fake deps). Files: src/agents-md.ts (combineInstructions, stripLegacyBlock), delete src/workspace-settings.ts.
- [x] 9.2 server: refresh before each submit in a folder and when a folder's rules change (applyFolder); new chat reads rules; open message carries modelInstructions (resolved agent instructions) so tests can see what the model gets; startup strips old copied AGENTS block from chat-instructions.json. Remove workspace-get/save/load-agents and load-agents handlers. DONE.
- [x] 9.3 Browser: workspace dialog edits AGENTS.md (workspace-agents-get/save); remove wsLoad and chat loadagents buttons.
- [x] 9.4 Tests: replace tests/workspace-settings.test.ts and the copy tests in tests/chat-folder.test.ts with equivalents (reason in NOTES). Suite green. Commit, push origin. Prod deploy only after asking.

## Goal 10: OpenAI-compatible endpoint for Home Assistant voice (started 2026-11-24, user approved design m02035)
Design: Home Assistant's conversation agent calls `POST /v1/chat/completions` (OpenAI shape). The model name `pi/<folder>` picks the workspace. One voice chat per folder, created on first use. Only the last user message is used (the app keeps the history). Own API key, separate from the login token, stored hashed. Voice chats get no runner tools unless the folder's voice-tools switch is on (default off).
Bind stays 127.0.0.1 unless the user decides otherwise (open question in STATE.md).
- [x] 10.1 src/api-keys.ts: generate key (shown once), store SHA-256 hash in DATA_DIR/api-keys.json (mode 600), verify with timing-safe compare; revoke. Tests: tests/api-keys.test.ts.
- [x] 10.2 Server: GET /v1/models (list `pi/<folder>` for every folder a chat uses); POST /v1/chat/completions non-streaming (stream:true -> 400 for now); bearer key required; unknown model -> 404 OpenAI error "No workspace named ...". Tests: tests/openai-api.test.ts.
- [x] 10.3 Voice chat per folder: stored mapping folder -> conversation id (DATA_DIR/voice-chats.json); created with folder settings; last user message submitted, answer returned; busy -> 409/429 with clear message. Tests in same file.
- [x] 10.4 Voice-tools switch per folder: workspace-config field `voiceTools` (default false = voice chats have no runner tools); applied to voice chats. Tests in tests/workspace-config.test.ts.
- [x] 10.5 Browser: settings panel to create/revoke the Home Assistant key (show once), and the per-folder voice-tools checkbox in the workspace dialog. Browser check needs user sign-in (pending).
- [x] 10.6 Docs: NOTES (decisions), STATE (LAN reachability needs a decision), docs/HOME-ASSISTANT.md with the HA setup (Extended OpenAI Conversation base URL, model name per agent). Live check with claude-haiku-5-5 at 100000 limit, logged in NOTES.

## Goal 11: Keep-going loop (started 2026-11-24, user request m02031; design to confirm)
Idea: when the model gives a final answer, the run can continue on its own with "Keep going." until the work is done or a limit is hit. Off by default, switched on per chat.
Pi Durable mechanism (node_modules/@earendil-works/pi-durable/README.md ~line 771, 843-869): hook GenerationTask `onYield` returning `{ continue: "Keep going." }` continues the same run; a user message queued meanwhile wins; `run.turns` resets per continue, so the loop must bound itself (count continues per user request). Alternative: `settings.afterFailedRun` is not the right tool (it only handles failed runs).
Stop rules to implement: the model says DONE (marker agreed in the prompt), max continues per request (default 5, cap 20), turn limit still applies, user steer or message ends it, stop button ends it.
- [x] 11.1 Confirm design with user: exact meaning of "keep going", stop marker, default max continues. (Open question: original wording of m02031 is not in the notes; ask user to restate.)
- [x] 11.2 src/keep-going.ts: pure decision function (answer, continues so far, cap, done marker) -> continue text or stop reason. Tests: tests/keep-going.test.ts.
- [x] 11.3 Wire onYield hook per chat (workspace or chat setting); record stop reason in transcript. Tests with faux provider.
- [x] 11.4 Browser toggle + stop reason shown. Browser check by user.
- [x] 11.5 Live check claude-haiku-5-5 at 100000 limit; log cost in NOTES.
- [x] 11.6 Docs and deploy (dev first; prod only if user asks).
- [x] 11.7 (2026-12-05, user observation) A finished task was prodded to keep going: DONE detection was exact-match only and the continuation asserted "The task is not finished yet." Fixed: lenient DONE (markdown/case/full-stop, still a lone word on the last line), continuation now asks "If complete, end with DONE; if not, continue", prompt: DONE uppercase alone on the last line, nothing after. Tests tests/keep-going.test.ts; live re-check with a multi-step file task (scripts/live-keep-going-task.mjs) stopped reason done; DONE-withheld case stops at cap without inventing work. See docs/NOTES.md 2026-12-05 keep-going DONE fix.

## Goal 12: web search tool, reusing Pi's pi-web-access (started 2026-11-25, user request m02581)
- [x] 12.1 Pin pi-web-access 0.48.0 (exact, --omit=peer), smoke-test its MCP server (4 tools, keyless exa search works).
- [x] 12.2 Built-in MCP server "web" in the app process (src/web-search.ts, src/mcp.ts builtin kind, src/harness.ts). Tools: mcp__web__web_search, fetch_content, get_search_content, source_check.
- [x] 12.3 Tests: tests/web-search.test.ts (3); mcp-ws list/remove expectations ignore built-ins.
- [x] 12.4 Docs: README config note, NOTES decisions. Commit.
- [x] 12.5 Dev deploy (docker compose up -d --build), healthz, one live Haiku check that uses web_search (haiku-5-5, ≤100000).
- [ ] 12.6 Prod only when user asks (deploy/production/deploy.sh).

- [x] Staged folder upload (user m00500): files go to a hidden staging dir in /workspace; commit by rename on success; discard on cancel; sweep stale. Plan: docs/PLAN-STAGED-FOLDER-UPLOAD.md. Waiting for answers to its 4 questions before step 1. Closed 2026-12-05: answers given in m00509 and implemented (see 4.6).
- [x] 4.6 Staged folder upload: folder files go to `<target>/.staging/<id>`, renamed into place on commit (clash gives -2), cancel or failure deletes, runner sweeps after 24 h. Tests: tests/staging.test.ts, tests/upload.test.ts.

## Plan: approval-gated push and GUI secrets (design: docs/DESIGN.md, decided 2026-11-28)
- [x] S1.1 Encrypted secret store (src/secret-store.ts): AES-256-GCM, name bound as AAD, master key file (64 hex), write-only API. Tests: tests/secret-store.test.ts.
- [x] S1.2 WS messages secrets-list, secrets-reauth (app token, 5 min window per socket), secrets-set, secrets-remove; audit log secrets-audit.log without values. Tests: tests/secrets-ws.test.ts (end to end).
- [x] S1.3 Config MASTER_KEY_FILE (default /run/secrets/master_key), compose secret master_key, setup-secrets.sh creates it.
- [x] S1.4 Secrets panel in global settings (names and times only; unlock form; set and remove).
- [x] S1.5 Dev deploy and live WS check (set/refuse/remove, audit, no plaintext on disk).
- [x] S2 Anthropic key in encrypted store DONE (checkbox was stale): LayeredCredentialStore + startup migrate() in src/credentials.ts, called from src/harness.ts; PR #63 merged as 3c1a9e6; tests/anthropic-store.test.ts (8) pass, re-verified 2026-12-06 (22/22 with secrets-ws).
- [x] S3 Bundle push tool: runner makes git bundle, app stores it, approval page lists commits and file names, app pushes main only after click. Policy tests.
- [ ] S4 Deploy dev, then new prod host (backup app-data first; one SSH step for master key and app token).

## Per-project secret grants (user m01438)
- [x] G1 Grant store (src/secret-grants.ts) + tests: default none, per folder, audit on change.
- [x] G2 WS messages secret-grant-set (re-auth required) + secrets reply includes grants; tests.
- [x] G3 Secrets panel: per-folder checkboxes and sidebar GitHub badge are built and unit-tested (tests/secrets-ws.test.ts); browser verified 2026-12-06 (agent_b) on dev: no token → grants box hidden/no badge; dummy github_repo_token saved → grants box shown (workspace root + alpha, both unticked/enabled), ticking alpha → "GitHub" badge on alpha header, unticking → badge gone, then secret removed via secrets-remove → box hidden again, secrets empty.
- [x] G4 git push checks grant for the chat's folder; needs conversation id in tool context (see DESIGN.md).
- [x] G5 Decision DONE (checkbox was stale): decided NO 2026-12-05 (user), recorded in docs/DESIGN.md and NOTES; not built, grants do not reach bash.

- [x] Agent-branch push: git_push takes branch agent/<name>-<task> (or main); origin branch pushed after approval. Files: src/git-policy.ts, src/git-push.ts, src/push-approval.ts, runner/git-bundle.ts, runner/server.ts, public/push-view.js. Tests: tests/git-agent-branch.test.ts, tests/runner-http.test.ts. Branch agent/a-push-branch (agent_a).

## Sidebar resize (user request)
- [x] agent_b agent/b-resize-chats: drag the border between the chats bar and the main column to change its width. Width saved in the browser (localStorage), clamped to 12–32 rem, arrow keys work on the handle. Files: public/index.html, public/chat-width.js (pure clamp/parse helpers), public/app.js, tests/chat-width.test.ts. Verify: unit tests for clamp and parse; static-files test serves the new module. Browser-tested 2026-12-06 (agent_b: ArrowRight 256->288, ArrowLeft restored, aria + localStorage chatsWidth).

## Plan: portal architecture rework (user m01542, 2026-12-05; review in NOTES)
- [x] A1 Allowlist: model gets only mcp__portal__remote_exec (src/mcp.ts PORTAL_ALLOWED_TOOLS); hosts and local_exec not installed. Test tests/portal-mcp.test.ts.
- [x] A2 (done 2026-12-05) Portal owns SSH: deploy/portal/admin.py admin API on :8001 (keygen, scan, add/remove host, test; own admin token secret); app talks HTTP to it (src/portal.ts), drops openssh-client and the portal-ssh mount; legacy key and pins imported once on start (deploy/portal/start.sh). Tests: deploy/portal/test_admin.py (22, via run-tests.sh), tests/portal-ws.test.ts (15, fake admin server). Dev deploy verified.
- [x] A3 (done 2026-12-05) Deploy: no uid pin needed for SSH any more (asyncssh does not look up passwd); volumes stay named; docs DESIGN.md updated. Dockhand stack has no portal service yet (see NOTES 2026-12-05).

## Plan: portal-mcp-server as remote-machine tools (user m00036: option 1 + GUI keys)
Claimed: agent_a, branch agent/a-portal-mcp. Upstream: TMYTiMidlY/portal-mcp-server 4.0.3 (PyPI, Apache-2.0).
Design (decided here, see NOTES 2026-11-28 portal):
- New compose service `portal`: python image, pip-pinned portal-mcp-server==4.0.3, streamable_http on 8000, bearer token from secret `portal_token`. Networks: tools (app<->portal) + egress (reaches SSH hosts). Non-root, read_only, cap_drop ALL.
- Shared volume `portal-ssh` mounted at /ssh: app writes (rw), portal reads (ro). Holds id_ed25519 (OpenSSH format, mode 600), id_ed25519.pub, known_hosts, hosts.yaml. Portal state/logs in volume `portal-state`.
- Key generation and host management only in the GUI: no shell, no CLI. Host add = ssh-keyscan, user confirms the fingerprint, then the app writes known_hosts + hosts.yaml.
- App registers portal as a code-defined http MCP server (name `portal`, reserved like `web`), bearer read from PORTAL_TOKEN_FILE. Token never sent to the browser.
- Settings panel: public key (copy), generate/regenerate (confirm), hosts list, add host (scan + fingerprint confirm), test connection, remove host.
Steps:
- [x] P1 (done 2026-11-28, tests/portal-keys.test.ts) src/portal-keys.ts: ed25519 keygen (OpenSSH public line, OpenSSH-format private key; PKCS8 was rejected by ssh), SHA256 fingerprint, hosts.yaml writer (validated fields, JSON-quoted scalars), known_hosts line. Tests tests/portal-keys.test.ts (verify with ssh-keygen when present).
- [x] P2 (done 2026-11-29: image builds, container healthy-start, bearer check 401/200 verified) Compose service `portal` + Dockerfile target `portal`; portal_token secret in scripts/setup-secrets.sh; openssh-client in app image; volumes portal-ssh and portal-state.
- [x] P3 (done 2026-11-29, tests/portal-mcp.test.ts 6 pass) McpManager: code-defined http server `portal` (reserved name, reconnect/start/stop), config PORTAL_URL / PORTAL_TOKEN_FILE. Tests with in-process HTTP fixture.
- [x] P4 WS messages portal-status, portal-keygen, portal-scan, portal-host-add, portal-host-remove, portal-test (BatchMode ssh test with the app key). Tests tests/portal-ws.test.ts.
- [x] P5 Browser panel (settings): key, hosts, scan/confirm, test, remove. Static-file test entry.
- [x] P6 (done 2026-11-28) Docs: NOTES, DESIGN/SECURITY (new trust boundary: model can run commands on configured hosts), STATE. Dev deploy: docker compose up -d --build, healthz.
- [x] P0 Test SSH target: deploy/ssh-test (done 2026-11-28, lab@127.0.0.1:2222, full sudo, key secrets/portal_test_key). Verified with portal-mcp-server remote_exec over stdio.
- [x] P7 (done 2026-11-28, test target only, no model calls) Live check: GUI keygen replaced key; public key added to pi-ssh-test-target-1; scan fingerprint confirmed; host add; portal-test ok ("pi-durable-web-ok"); portal MCP remote_exec on lab exit 0 (hostname, sudo -n whoami = root). Real-machine check still needs the user to name a host.

## Plan: voice chat via audio.cpp (user m00803, m00812; approved by request)
Server http://192.168.1.10:8085 (see NOTES "Voice (audio.cpp) API probe"). STT citrinet-asr, TTS chatterbox-turbo.
- [x] V1 src/voice.ts: VoiceClient (stt multipart /v1/audio/transcriptions, tts JSON /v1/audio/speech -> wav), timeouts, size and text limits. Config AUDIO_URL (empty = voice off), AUDIO_STT_MODEL, AUDIO_TTS_MODEL, AUDIO_TTS_VOICE in src/config.ts. Tests tests/voice.test.ts against a fake HTTP server.
- [x] V2 WS messages in src/server.ts: voice-status -> voice {available}; voice-stt {audio base64, mime} -> voice-text {text}; voice-tts {text} -> voice-audio {audio base64 wav}. Limits enforced. Tests tests/voice-ws.test.ts.
- [x] V3 Browser: mic button (MediaRecorder) fills #msg with transcript for review; "Read replies aloud" toggle; per-reply play button. Static test + agent-browser check on dev (mic can be faked).
- [x] V4 Docs: DESIGN.md voice section, NOTES, STATE; compose AUDIO_URL env; deploy dev; live check STT+TTS (local models, no paid API).
- Decisions: audio goes through the app container only (runner never sees it); voice off unless AUDIO_URL set; no audio stored on disk.

## Plan: GUI-configurable voice server (user m01172, 2026-12-02)
- [x] C1 Architecture rule in docs/DESIGN.md: features that need config get a GUI setting; env is the default only.
- [x] C2 src/audio-settings.ts + WS audio-url + Settings → Voice server form; tests/audio-settings.test.ts, tests/audio-url-ws.test.ts (suite 350/350).
- [x] C3 README config table and voice section updated; dev deploy and live WS check.

## Goal 13: per-host SSH MCP toggles and folder defaults (user m02073, 2026-12-05)
- [x] 13.1 Each portal host is an MCP server `ssh-<host>` (tool `mcp__ssh-<host>__remote_exec`, host fixed). src/mcp.ts. Tests: tests/portal-mcp.test.ts, tests/ssh-hosts.test.ts.
- [x] 13.2 Per-folder `enabledMcp` allowlist; new folders start with `[]`. src/workspace-config.ts (mcpDisabledFor), src/server.ts ("new" handler). Tests: tests/workspace-config.test.ts, tests/ssh-hosts.test.ts.
- [x] 13.3 Host list refresh on portal host add/remove; ssh-<host> cannot be removed via mcp.json. Test: tests/ssh-hosts.test.ts.
- [x] 13.4 Docs: docs/UPGRADING.md (rename, folder default), docs/DESIGN.md, docs/NOTES.md, README.
- [x] 13.5 Live check on dev (2026-12-05): PASS. ssh-lab enabled for folder sshlive-check; model called mcp__ssh-lab__remote_exec (hostname on lab, stdout f994709147ad, exit 0). Switched off: workspace reply shows ssh-lab disabled:true. One claude-haiku-5-5 call, cost about $0.01 (estimate). Script: scripts/live-ssh-check.mjs.
- [x] 13.6 Dev cleanup (user m02485): removed sshcheck* test folders and their workspace-config entries; app restarted. Chat transcripts kept (see NOTES).

## Plan: Allow always for pushes (agent_b, 2026-12-05)
- [x] AA1 "Pushes without asking" is a per-chat setting: when on, git_push from that chat skips the approval card (the fast-forward check and transcript result still run). Approve card gets an "Allow always for this chat" choice (approve only, a rejection never turns it on). Turning it on or off needs the app token window; audited. Stored in DATA_DIR/push-allow.json (fail closed). Files: src/push-allowlist.ts, src/push-approval.ts, src/harness.ts, src/server.ts, public/push-view.js, public/app.js, public/index.html. Tests: tests/push-approval.test.ts (4 new). Branch agent/b-push-allow-always.

## Investigation: agent b UI change (user m02552, 2026-12-05)
- [x] Confirm in a logged-in browser that the portal re-auth and secrets forms show/hide as intended after 23048de. DONE 2026-12-06 (agent_b: locked=disabled, unlocked=enabled + note, Scan disabled while host empty).

## Goal: app binds 0.0.0.0 by default (user m02610, 2026-12-05)
- [x] compose.yaml app port `${APP_BIND:-0.0.0.0}`; preflight default 0.0.0.0 as an ok line (not warn); tests/preflight.test.ts updated; UPGRADING section 3 rewritten. Suite 373/373. Dev redeployed: 0.0.0.0:8787, healthz ok, LAN address returns 200.
- [x] MG1 github_merge tool: merges an open agent/<name>-<task> PR into main with a merge commit pinned to the checked head SHA; grant-gated; refuses drafts, closed/merged PRs, non-main bases, bad heads. Files: src/github-merge.ts, src/harness.ts, tests/github-merge.test.ts (8). Branch agent/b-github-merge.

## Plan: per-folder workspace confinement (user request, agent_b)
Claimed: agent_b, branch agent/b-folder-confinement.
Rule: a chat in folder F can use only /workspace/F (files and bash cwd). A per-folder switch "orchestrator"
(default off in workspace-config.json, field `orchestrator`) lets chats in F see the parent /workspace and all its
subdirectories. Chats with no folder keep the workspace root. The runner is the enforcer; the app sends the scope.
- [x] C1 runner/confine.ts: pure decision (scope + candidate path -> allowed/refused), symlinks followed. Tests tests/confine.test.ts.
- [x] C2 workspace-config: `orchestrator` boolean field (clean + check). Tests in tests/workspace-config.test.ts.
- [x] C3 runner/server.ts: x-confine header (folder, orchestrator) checked on file ops, staging and exec cwd. Tests tests/runner-confine.test.ts.
- [x] C4 app: send the scope with every runner call from the chat's folder setting (src/tools/remote-env.ts, src/harness.ts). Tests.
- [x] C5 browser: "Orchestrator" checkbox in the workspace dialog, with a one-line explanation. Static test.
- [x] C6 docs: DESIGN.md trust boundary, NOTES, STATE. Typecheck + test, commit, PR, merge. (agent_b, branch agent/b-confinement-docs)

## Plan: billion-context port to Pi Durable (user request m00001, decisions m00099/m00104, 2026-12-05)
Branch agent/a-billion-context-port. Design: docs/BILLION-CONTEXT-PORT.md. Scope: phases 1-2. Default on per chat (can be turned off). Replaces Durable compaction (`root.configure({compaction:{enabled:false}})`). Block ops deferred.
- [x] BC1 Port compress-input parser (src/billion-context/parse-compress-input.ts + kernel-types.ts, MIT header, THIRD_PARTY/billion-context-LICENSE). Tests: tests/bc-parse.test.ts (10). Refs moved to BC4 (they need CoreMessage types).
- [x] BC2 Tool-pair and turn integrity checks (src/billion-context/tool-pairs.ts, turn-integrity.ts). Tests: tests/bc-integrity.test.ts (8).
- [x] BC3 Extension shell "billion-context" (src/billion-context/extension.ts, settings.ts), default on, per-chat off via extensions.remove, harness.ts/server.ts wiring. Test: tests/bc-extension.test.ts (5). defineDoc bc.folds moves to BC4.
- [x] BC4 Refs + folds (src/billion-context/refs.ts, folds.ts). Folds are Durable entries with `edits` (kind bc.fold, FOLD_KIND), so Durable applies them to each request; no custom beforeRequest hook. Refs are per model-bearing entry, m00001 by transcript order. Tests: tests/bc-view.test.ts (5), faux provider, no live call (haiku not needed).
- [x] BC5 Tools compress, decompress, acp_status (src/billion-context/tools.ts, wired in extension.ts). Unfold = bc.unfold entry whose edits restore originals (later edit per target wins). Tests: tests/bc-tools.test.ts (3, faux). Structured output/details not used yet.
- [x] BC6 Compaction off when folding is on (applySettings sets compaction.enabled = billionContext === false). Tests: tests/bc-compaction.test.ts (2, real harness + faux). Risk: long chats have no automatic fold until BC7.
- [x] BC7 search_context (src/billion-context/search.ts, kernel tokenizer/stemmer ported) and automatic nudge (src/billion-context/nudge.ts: per-request note at 60% and 85% of the chat's context limit, never stored). Tests: tests/bc-search-nudge.test.ts (6). DEFERRED to a later step: rules (acp_rule, rules.ts), protected ranges (protected.ts), kernel-style search algorithms; see NOTES.
- [x] BC8 UI: "Fold context" per-chat switch (ws type billioncontext), fold/unfold transcript lines (public/billion-context-view.js), credit line with link (public/index.html #bccredit). Tests: tests/billion-context-view.test.ts (5). Browser visual check not done; served check via login + curl done.
- [x] BC9 Live check with claude-haiku-5-5 (context limit 100000): scripts/bc-live-check.mts, 4 turns, one real compress; fold created (m00001-m00004), later answer recalled both words. Cost: a few cents (see NOTES).
- [x] BC11 Compress ref fix (agent_c, 2026-12-05): per-request "Valid refs" note at end of request, valid range in the out-of-range error; tests/bc-refs-note.test.ts; live check bc-live-check.mts. Per-message ref tags still open (see NOTES).
- [x] BC12 Ref-note parroting fix (agent_b, 2026-12-06, branch agent/b-ref-note-fix): per-request ref note removed from ordinary requests (it became the model latest user turn and it answered it every turn); range only with fold/nudge notes; acp_status reports the range on demand. Tests tests/bc-refs-note.test.ts; see NOTES 2026-12-06 agent_b ref-note fix. Needs dev redeploy.
- [x] BC10 Docs: README (Fold context section), BILLION-CONTEXT-PORT status, NOTES, STATE; typecheck + test; PR and merge (see NOTES for PR number).
Deferred (user): block ops acp_retire/acp_restore/acp_rewrite. Not in scope: absorb, cache report.

## Security audit fixes (agent/security-audit-fixes, 2026-12-05)
- [x] SA1 H1: git token only sent to https://github.com; other git remote hosts refused (src/git-policy.ts, src/git-push.ts). Tests: tests/git-policy.test.ts, tests/git-push.test.ts.
- [x] SA2 Re-auth gates (app token, 5 min window per socket) on git-remote, auth-set/clear, api-key-create/revoke, portal-scan, mcp-add/update/remove, audio-url, secrets, grants. Tests: tests/reauth-gate.test.ts.
- [x] SA3 Settings GUI: one unlock bar, left-hand sections, gated areas disabled while locked; unlock errors only in the unlock bar. Test: tests/settings-gui.test.ts. Browser-checked on a throwaway server.
- [ ] SA4 Audit decisions D1–D6 (stdio MCP sandbox, confined bash network, app port default, Anthropic key encryption, API key expiry, upload cap). Need user decisions; see docs/NOTES.md.

## Feature request: taller settings page (agent_b, 2026-12-05, branch agent/b-settings-height-clean)
- [x] SH1 Global settings dialog: taller on desktop, scrolls inside and shrinks on small screens (public/index.html CSS).
- [x] SH2 Browser visual check on dev DONE 2026-12-06 (agent_b, agent-browser in dev runner: Settings 896x519, maxH 553, overflow auto).

## Goal 13: browser tool for chats (started 2026-12-05, user request m00001)
Ask: add the browser functionality of this harness (agent-browser CLI) to Pi Durable.
Spike result and pitfalls: docs/NOTES.md 2026-12-05 browser tool. Chrome runs in the runner container; confined chats need --no-sandbox inside bwrap and a per-chat daemon.
- [x] 13.0 Feasibility spike (runner container, bwrap). Recorded in NOTES.
- [x] 13.1 DECISION (user 2026-12-05): (b) browser only for orchestrator chats first. Folder switch "Browser" (default off) is required too; confined chats get no browser tool at all (removed from the conversation), and the runner refuses a confined scope as defence in depth. Chrome runs unsandboxed in the runner container (no bwrap for the browser; the container + no credentials is the boundary).
  Files: runner/browser.ts (argv builder + guards), runner/server.ts (/v1/browser), src/browser.ts (app tool), src/harness.ts + src/server.ts (enable flag, tool removal), src/workspace-config.ts + public/index.html + public/app.js (folder switch), Dockerfile (runner only). Verify: tests/runner-browser.test.ts, tests/browser.test.ts, tests/workspace-config.test.ts; new suite + docker build + healthz; live example.com.
- [x] 13.2 Runner image: Chrome libs + Chrome for Testing 158.0.8127.107 + agent-browser 0.43.0 in the runner target only (Dockerfile). Runner rebuilt; healthz ok.
- [x] 13.3 Runner endpoint /v1/browser: argv array (no shell, execFile), per-chat AGENT_BROWSER_SESSION + HOME under /tmp, 60 s timeout, 20k output cap, command allowlist + forbidden flags + public-address guard (runner/browser.ts). Tests: tests/runner-browser.test.ts (no Chrome needed).
- [x] 13.4 App tool `browser` (src/browser.ts, replay unsafe): args + usage note, text result, screenshot/pdf paths in the workspace. Tests with fake runner + faux model: tests/browser.test.ts.
- [x] 13.5 Folder switch "Browser" (default off) in workspace-config and the workspace dialog (needs Orchestrator too; removed from confined/voice-no-tools chats). Tests: tests/browser.test.ts, tests/workspace-config.test.ts.
- [x] 13.6 Live check: runner container example.com open+snapshot+screenshot verified, /v1/browser verified end-to-end (open, snapshot, confined refused, localhost refused, auth refused, --profile refused), and one live haiku-5-5 call used the browser tool itself (open + snapshot -i, quoted title/link, DONE; scripts/live-browser-check.mjs). First attempt was blocked by low Anthropic credit (2026-12-05); passed after the credit was funded.
- [x] 13.7 Docs (README, PLAN, NOTES), deploy dev (docker compose up -d --build), healthz ok.

## Goal 14: multiple LLM providers — Meta Muse + standard OpenAI (2026-12-05, user request m00001)
- [x] 14.1 Register pi-ai's meta (Muse: muse-ember, muse-spark; META_API_KEY) and openai (standard OpenAI API; OPENAI_API_KEY) providers alongside anthropic in src/harness.ts. Anthropic-only message-threads wrappers stay Anthropic-only.
- [x] 14.2 ChatSettings.provider (optional, absent = anthropic for old files); model picker grouped by provider; workspace defaults and reviewer model carry provider too. Tests: tests/multi-provider.test.ts (providerOf, settings round-trip, key formats, catalog lookup per provider + cross-provider refusal, per-provider store names, workspace pin).
- [x] 14.3 Provider keys: Settings → Provider keys (anthropic/openai/meta), encrypted store under anthropic_api_key/openai_api_key/meta_api_key; optional Docker secret files OPENAI_API_KEY_FILE/META_API_KEY_FILE (src/config.ts). Existing tests updated where the design changed (anthropic-store: other providers now use the store; secrets-ws message wording) — reason in docs/NOTES.md.
- [x] 14.4 Suite: npm run typecheck && npm test 576 pass. Deploy dev: docker compose up -d --build, healthz ok. Docs: README, PLAN, NOTES, STATE.
- [ ] 14.5 Live check with a real OpenAI/Meta key (needs user key; browser-entered key, then one short chat on each provider). No paid call made yet.
## Feature request: working indicator (agent_b, branch agent/b-working-indicator)
- [x] WI1 Server: send `working` label in every view message, from pi.live.run (src/working.ts). Tests tests/working.test.ts.
- [x] WI2 Browser: #working indicator above the composer, shown/hidden from the view label, with spinner CSS (public/working-view.js, public/app.js, public/index.html). Tests tests/working-view.test.ts. Verify: typecheck + test, commit, PR, merge.

## Feature request: delete a folder from /workspace (agent_b, branch agent/b-folder-delete) (user chose Option 1: delete files on runner, hide its chats with history kept, drop settings/pins/grants/voice, re-auth required)
- [x] FD1 Pure plan + runner delete: src/folder-delete.ts (planFolderDelete), runner/folder-delete.ts (symlink-safe, plain name only). Tests: tests/folder-delete.test.ts.
- [x] FD2 Server WS `folder-delete`: validate, re-auth refusal + audit, runner first (failure = no state change), then hide chats, drop workspace config/pins/grants/voice, audit ok, move active chat. Tests: tests/folder-delete-ws.test.ts (real app + real runner; runner failure leaves state).
- [x] FD3 Browser: Delete section in #wsdlg, typed-name confirm, folder-deleted handler. Tests: tests/workspace-dialog.test.ts (5 sections).
- [x] FD4 Verify: typecheck clean; targeted 15/15 pass; full suite 615 tests, 602 pass, 5 fail (pre-existing bwrap-env, same as clean main), 8 skipped. Browser check DONE 2026-12-06 (agent_b: Delete section + hint verified in wsdlg, nothing deleted).

## Bug: bash unavailable with Orchestrator off (agent_b, branch agent/b-bwrap-fix) — user chose Option 1: keep fail-closed, fix deployment
- [x] BW1 runner/sandbox.ts: `--unshare-user-try` in sandboxArgvForDir (userns if allowed, CAP_SYS_ADMIN path if host blocks userns). compose.yaml + deploy/production/compose.yaml: runner `cap_add: [SYS_ADMIN]` (+ prod `seccomp=unconfined`, previously missing).
- [x] BW2 Tests: sandbox.test argv assertion; runner-mcp / runner-mcp-sandbox skip when bwrap probe cannot create namespaces in this env (was 5 pre-existing fails). Verify: typecheck clean; npm test 616 tests, 603 pass, 0 fail, 13 skipped.
- [x] BW3 Redeploy dev per README (user, TrueNAS): confined bash STILL refused. Evidence: CapBnd had SYS_ADMIN but CapEff 0 for uid 3013; manual bwrap probe Permission denied. cap_add alone does not survive non-root exec. PR #103 merged as 2f9a7cc (head 92b0ea3) is not sufficient on this host.
- [x] BW4 File cap on bwrap (agent_b, branch agent/b-bwrap-setcap): Dockerfile runner stage `setcap 'cap_sys_admin+ep' /usr/bin/bwrap` (+ libcap2-bin, getcap in build log); compose.yaml + deploy/production/compose.yaml comments; tests/runner-image.test.ts pins it. Verify: typecheck clean; full suite 634 tests, 621 pass, 0 fail, 13 skipped (exec-capable TMPDIR). Merged: PR #107 as 3e15631 (head c1fd375). SUPERSEDED by BW5: after redeploy confined bash still refused; one-off tests showed the file cap is a dead end for bwrap ("Unexpected capabilities but not setuid"; no-new-privileges blocks it; exec EPERM without SYS_ADMIN in bounding set). AppArmor docker-default is the blocker.
- [x] BW5 AppArmor unconfined (agent_b, branch agent/b-bwrap-apparmor): compose.yaml + deploy/production/compose.yaml runner `security_opt` adds `apparmor=unconfined`; remove `cap_add: [SYS_ADMIN]` and Dockerfile setcap/libcap2-bin (reverted). tests/runner-image.test.ts rewritten to pin apparmor=unconfined (+ seccomp/no-new-privs) and assert no cap_add/setcap. Evidence: docker inspect AppArmorProfile docker-default; one-off container (cap-free bwrap copy + apparmor=unconfined + seccomp=unconfined) printed `sandbox-ok`. Verify: typecheck clean; full suite 637 tests, 624 pass, 0 fail, 13 skipped (exec-capable TMPDIR). Merged: PR #112 as 4aa2d5a (head 55f88cb). Next: user redeploy dev on TrueNAS, confined bash check (Orchestrator off).
- [x] BW6 runner tmpdir crash (agent_b, branch agent/b-bwrap-tmpdir): after BW5 redeploy the sandbox probe passed, but confined+internet bash crashed the runner handler: `ReferenceError: tmpdir is not defined at egressSetup (/app/runner/server.ts:309)` — runner/server.ts used tmpdir() with no node:os import, closing the connection ("runner closed the connection before the command finished"). Fix: `import { tmpdir } from "node:os"`. Why missed: tsconfig.json includes only src/ (runner/ never typechecked) and no test exercised egressSetup (internet-on confined path). Regression test: tests/runner-confine.test.ts "a confined command with internet on runs" (gated on bwrapOk like the other sandboxed exec tests). Verify (Orchestrator on): typecheck clean; tests/runner-confine.test.ts 10/10 pass (default TMPDIR); full suite 644 tests, 639 pass, 2 fail, 3 skipped — the 2 fails are the pre-existing tests/runner-browser.test.ts noexec failures (default /tmp is noexec here; same 2 pass 11/11 with exec-capable TMPDIR=$PWD/.tmp-test, which itself breaks runner-confine's sandboxed tests via the /workspace-prefix double-map in toHost, so the suite was run with default TMPDIR and runner-browser verified separately). Merged: PR #116 (merge commit 4556fe6, head a4be99d). Next: user redeploys dev docker, then confined bash check with Orchestrator off. Files: runner/server.ts, tests/runner-confine.test.ts, docs (PLAN/STATE/NOTES/BUG).

## Feature request: organize/redesign the folder settings page (agent_b, branch agent/b-folder-settings) [~] agent_b agent/b-folder-settings
- [x] FS1 Reorganize #wsdlg into labeled sections (Model and limits / Tools and access / Rules / Files) with section CSS; keep every id, form and app.js behaviour unchanged. Files: public/index.html. Verify: tests/workspace-dialog.test.ts.
- [x] FS2 Browser visual check on dev DONE 2026-12-06 (agent_b: wsdlg /workspace/alpha 736x508, all sections + controls present; test chat created in alpha).

## Main area redesign (2026-12-05, agent_a, branch agent/main-area-redesign)
- [~] agent_a agent/main-area-redesign MA1 Plan + finished markup/CSS/JS written in docs/redesign (MAIN-AREA-REDESIGN.md, main-area.css, top.html, bottom.html, build.mjs, apply-code.py, mock.js, files/, shots/). Trial run reviewed: 657 tests pass, browser checked (status dot ok, popover, Settings dialog, Sign out, send, notice). Not applied to the app.
- [x] agent_a agent/a-chats-settings-redesign CH1 Redesign the Chats column and the Settings page in the MA2 style (ghost buttons, hairlines, quiet labels): gallery before/after screenshots in docs/redesign/chats-settings/, CSS + small markup only, no JS behaviour change.
- [x] MA2 Implemented by agent_a (user m00258: "MA2 was you") on branch agent/a-main-area-implement: ran docs/redesign/MAIN-AREA-REDESIGN.md sections 4-5 exactly as written (build.mjs --apply, apply-code.py), full checklist in section 8 verified in a real browser on dev. Suite 660 pass. One item blocked: the live tool-using run (Anthropic credit balance too low, 400 on every call) - see docs/NOTES.md 2026-12-05 MA2 entry. Tool rows, Steer/Stop, notice and branch were verified with real transcript data and the instantly-erroring run instead.
- [x] agent_a agent/a-scheduled-events SE1 Scheduled and recurring agent events (user 2026-12-05). Design (from Pi Durable 1.6.0 docs + other harnesses: OpenClaw, Hermes, Mastra, DeepSeek harness): Pi Durable has only durable one-shot sleeps (defineTask + runtime.sleepUntil, README "Sleeping and Waking Up"); no cron/recurring primitive, no schedule store, no catch-up policy. So the scheduler lives in the host app process: persisted schedule rows + a setInterval tick (30-60s) + firing = submit a prompt into a chat. Decisions: (a) delivery target = existing chat, prompt lands as a user turn (reuses conv.submit path src/server.ts:765); (b) catch-up = latest-only (downtime coalesces missed occurrences, never replays; DeepSeek harness rule); (c) idempotency via stable per-occurrence requestId (Pi Durable returns the existing submission for a repeated requestId); (d) busy chat: queue as followUp, never reject; (e) schedule kinds v1 = every (interval >=60s, anchor-aligned), daily HH:mm in an explicit timezone, weekly weekdays+time; full cron expressions deferred to v2; (f) single tick owner: the app process only (default setTimer; no onWake/alarm - app is always-on Docker); (g) UI: create/list/pause/resume/delete/run-now from the Chat options popover + a Schedules section; each row shows next run + last run outcome. Steps: SE1a src/schedule.ts (next-run computation for every/daily/weekly, latest-only catch-up, all unit-tested with a fake clock); SE1b persistence (SQLite table + CRUD in the app store, restart-survival test); SE1c tick wiring in src/server.ts (submit with sched-<id>-<occurrence> requestId, busy=followUp, failure recorded not crashed); SE1d UI (popover form + list, MA2 styling); SE1e browser check on dev (create a 1-min schedule, watch it fire into the chat; pause/delete); SE1f docs (NOTES entry, STATE). Verify each step: npm run typecheck && TMPDIR=/var/tmp npm test; never delete/weaken a test. Files: src/schedule.ts (new), src/server.ts, public/index.html, public/app.js, tests/schedule*.ts.
DONE 2026-12-05 on branch agent/a-scheduled-events: SE1a (bf78641) next-run maths + persistence (src/schedule.ts, tests/schedule.test.ts, 9 tests incl. BST boundary + catch-up coalescing); SE1c (0b5286f) tick + CRUD in src/server.ts (tests/schedule-server.test.ts); SE1d (a5de1ea) UI in the Chat options popover (tests/schedules-ui.test.ts). Persistence is schedules.json in dataDir (atomic tmp+rename, tolerant load), NOT a SQLite table as first drafted - the app's other data files are JSON too. Suite 684 pass (was 670 at PR #127 merge; one MA2 header-button count test updated 2->3 for the new "Add schedule" popover button, noted in NOTES). SE1e browser-verified on dev (connected, no console errors; add shows "every 1 min · next ...", Run now records "last: submitted", Pause/Resume and Delete work, kind rows toggle; schedules.json on disk is [] after delete). LIVE check passed 2026-12-05 after the Anthropic top-up: a real 1-minute schedule fired via the tick (~81s) and the model answered exactly 'schedule-fired' in the chat; the row recorded 'last: submitted' with next run advanced; schedule deleted after. See NOTES 2026-12-05 live checks entry.

## Discovery pass 2026-12-06 (agent_b, branch agent/b-discovery-dev-verify)
- [x] agent_b agent/b-discovery-dev-verify DV1 DONE via separate dev stack (project `pi-durable-web-dev-verify`; checkout `/mnt/servicesTank/docker-volumes/pi/Pi-Durable-Web-Dev-Verify` at main `7802d32`; `127.0.0.1:18787`; containers `pi-durable-web-dev-verify-{app,runner,portal}`). Verified 2026-12-06: healthz `ok`; WS `push-allow-set` refusal returned `reauth:true`; confined bash (Orchestrator off, internet on) ran `pwd` in `/workspace/alpha` with `exitCode 0`. Existing harness containers (`pi-durable-web-app-1`, `pi-durable-web-runner-1`, `pi-durable-web-portal-1`) were not rebooted/restarted/recreated/stopped. Files: docs/IDEAS.md, docs/PLAN.md, docs/STATE.md, docs/NOTES.md (verification only; no new feature).
- [x] agent_b agent/b-discovery-dev-verify DOC1 STATE under-60 cleanup (docs-only; no code change). Files: docs/STATE.md (rewrite under 60 lines, keep DV1/branch/test facts, drop stale merged history), docs/PLAN.md (this claim), docs/NOTES.md (one-line decision). Verified 2026-12-06: `wc -l docs/STATE.md` = 21; `git diff --check` clean; targeted push/reauth suites 20/20. Do not touch existing harness containers.

## Browser GUI checks via harness browser (agent_b, 2026-12-06, branch agent/b-browser-gui-checks)
- [x] agent_b agent/b-browser-gui-checks BG1 DONE 2026-12-06: harness browser is public-only, so sign-in GUI was done with agent-browser inside the dev runner via SSH (session gui3). SH2/FS2/FD4/sidebar-resize/portal re-auth PASS; G3 partial (dev has no secrets, grants box hidden as designed). harness browser works on public sites (example.com open + snapshot) but refuses non-public IPs, so it cannot reach the 127.0.0.1/LAN-only dev/prod stacks. Sign-in GUI items (SH2, FS2, G3, FD4, sidebar resize, portal re-auth/secrets investigation) remain open pending a public/tunnel dev URL or SSH agent-browser in the dev runner. Files: docs/STATE.md, docs/NOTES.md, docs/PLAN.md (docs only). Verify: browser open/snapshot on example.com; browser open on 127.0.0.1:18787 refused; typecheck clean; npm test 679 pass / 2 pre-existing fail.

## Keep-going default: on for 1 round (agent_b, branch agent/b-keep-going-default) [~] agent_b agent/b-keep-going-default
- [x] KG-D1 All chats keep going by default for 1 round (user 2026-12-09): settings.json "keepGoing" missing entry = {on: true, maxContinues: 1}; explicit on:false stays off. Files: src/keep-going.ts, src/keep-going-hook.ts, src/harness.ts (comment), public/app.js, public/index.html, README.md, tests/keep-going.test.ts, tests/keep-going-hook.test.ts. Verify: keep-going tests 18/18 in this container; typecheck + full suite need a normal host (this sandbox has no /proc for tsc and bwrap runner tests fail on the clean tree too) — see NOTES 2026-12-09.

## Feature request: working indicator next to the chat name in the sidebar (user 2026-12-09) [ ]
Request: chats that have an agent currently working should show a working indicator near the chat's name in the sidebar chat list, not only in the open chat. The existing working indicator (WI1/WI2 above) only covers the open chat: the server sends `working` in the `view` message for the conversation watched by `openChat()` in src/server.ts, and `chatList()` only lists id/title/parentId/folder from ConversationRecord (which carries no live docs), so the browser cannot know whether a non-open chat is working today.
- [ ] SWI1 Spike/decide how to know a non-open chat is working, and record the choice in NOTES.md. Options to check against the installed pi-durable types (read node_modules/@earendil-works/pi-durable first, per repo rule): watch every conversation per socket and broadcast changes, vs poll submissions/live state on an interval. Files: src/server.ts, src/working.ts (reuse isWorking/workingLabel from pi.live.run/compactions; the state must stay server-derived, never an optimistic browser flag, so it cannot stick after abort/error/disconnect, same principle as WI). Verify: written decision + cost note (watches per chat vs polling) in NOTES.md.
- [ ] SWI2 Server: include working state in the `chats` message (e.g. `working: true` per chat, or a working-id set), refreshed when any chat starts/stops working, not only when the list is re-sent. Keep the open chat's #working behaviour unchanged. Files: src/server.ts, src/working.ts. Verify: tests (new tests/working-sidebar.test.ts or extend tests/working.test.ts) — a busy non-open chat is marked working and the mark clears when the run ends.
- [ ] SWI3 Browser: renderChats in public/app.js shows the indicator next to the chat name (spinner/dot with the working label as title/aria-label), via a pure helper in public/working-view.js so it is testable without a browser; CSS in public/index.html. Open question to settle in SWI1: a working chat hidden by a collapsed folder or by CHAT_PREVIEW_COUNT — show it anyway, or only mark it when visible. Files: public/app.js, public/working-view.js, public/index.html. Verify: tests/working-view.test.ts additions; static-files test still passes.
- [ ] SWI4 Verify + docs + merge: `npm run typecheck && npm test` on a normal host (this chat container lacks /proc for tsc and bwrap runner tests fail on the clean tree too — see STATE.md), browser check on a dev stack (start a run in chat A, switch to chat B, indicator is on A and clears when A finishes), NOTES.md/STATE.md updated, PR + merge per docs/WORKFLOW.md. Dev deploy only; prod only if the user asks.

## Feature request: show steer messages while they are queued (user 2026-12-09) [ ]
Request: when a Steer message is sent it disappears until the agent acts on it; the user should be able to see that a message is queued for steering. Today `send("steer")` in public/app.js clears the input as soon as the submit is sent, and the steer only becomes a transcript entry after the current tool step (NOTES 2026-11-22; tests/steer.test.ts) — until then it is invisible. Scoping finding: a queued steer is NOT lost — the steer test shows it sitting in the `pi.inbox` document of the watch view (`watch.value.docs["pi.inbox"]`), and the pi-durable README describes pi.inbox as the queued submissions of a busy conversation. The server simply never sends the inbox to the browser, unlike `questions`/`pushes` (pendingQuestions/pendingPushes from docs). The same inbox should also hold follow-up messages sent while busy; SQ1 confirms whether the two can be told apart there.
- [ ] SQ1 Spike: dump the real shape of `pi.inbox` for a queued steer and a queued follow-up (faux provider, run parked on ask_user as in tests/steer.test.ts; read the installed pi-durable README/types first per repo rule). Decide: show steer only, or steer + follow-up labelled differently. Record the shape and the decision in NOTES.md. Files: tests/steer.test.ts (extend or new tests/steer-queued.test.ts), src/steer.ts (new, pure extractor like src/ask.ts pendingQuestions). Verify: extractor unit tests against the real inbox shape, odd shapes fall back to empty (never throw).
- [ ] SQ2 Server: send the queued messages with every `view` message (e.g. `queued: [{ text, kind }]`, next to `questions`/`pushes` in the openChat watch callback and initial view in src/server.ts). State stays server-derived from pi.inbox — never an optimistic browser flag — so it survives reload/chat switch and cannot stick after abort/error. When an item leaves the inbox it has become a transcript entry, so the queued card must disappear at the same time (no duplicate showing). Files: src/server.ts, src/steer.ts. Verify: server test — steer sent mid-run appears in `queued` while parked, and is gone once it joins the run and appears in entries.
- [ ] SQ3 Browser: render the queued messages above the composer / below the transcript (the question-card area, public/app.js renderQuestions pattern), each marked as queued for steering (e.g. "Queued — will join after the current step"), text set with textContent only. Pure rendering helper in a new public/steer-view.js so it is testable without a browser; CSS in public/index.html. Out of scope unless SQ1 says it is free: editing or withdrawing a queued message. Files: public/app.js, public/steer-view.js (new), public/index.html, src/server.ts PUBLIC_FILES. Verify: tests/steer-view.test.ts (queued shown, empty list renders nothing, text is escaped/not HTML); static-files test serves the new module.
- [ ] SQ4 Verify + docs + merge: `npm run typecheck && npm test` on a normal host (this chat container lacks /proc for tsc and bwrap runner tests fail on the clean tree too — see STATE.md), browser check on a dev stack (send a steer during a long tool step: it stays visible as queued, then becomes a normal transcript message with no duplicate), NOTES.md/STATE.md updated, PR + merge per docs/WORKFLOW.md. Dev deploy only; prod only if the user asks.

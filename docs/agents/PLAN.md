# PLAN

Finished Nov-Dec 2026 sections and done cards are archived read-only in docs/agents/archive/PLAN-2026-11-and-12.md.



## Workflow cleanup: smaller agent files, visible claims (owner 2026-12-18) [x] agent_a agent/a-workflow-cleanup — MERGED PR #510 (merge 21e0db485866f35b2acb534db5b84e592c3aeb87, pinned head b19a44135c2dacf10e916357188730655f2f5972)

- [x] WF-1 standing rules first — Depends: nothing — cards/WF.md
- [x] WF-2 stale claims — Depends: WF-1 — cards/WF.md
- [x] WF-3 archive finished work — Depends: WF-1, WF-2 — cards/WF.md
- [x] WF-4 one file per card — Depends: WF-3 — cards/WF.md
- [x] WF-5 claims everyone can see — Depends: WF-4 — cards/WF.md (blocked route recorded; fallback active — see WORKFLOW.md rule 3 + NOTES.md WF-5 entry)

Full card text: docs/agents/cards/WF.md. Archive pointer: docs/agents/archive/PLAN-2026-11-and-12.md.

## Pi Durable voice: hands-free listening, streamed replies, barge-in, tuning [ ]

Owner decisions (2026-12-18): Silero VAD approved, reversing the PR #379 ruling against vad-web (L1 adds the vendored assets, the `.wasm`/`.onnx` MIME types and `'wasm-unsafe-eval'` in the CSP); the Smart Turn v3 end-of-turn service is approved to run in the app's own compose stack beside the app, internal-only (V0-4). Source: the owner-supplied voice plan of 2026-12-18 (read at main 101fb44, PR #506), reformatted into PLAN cards and ambiguity-resolved 2026-12-19; inserted at the top of the queue 2026-12-19 per owner instruction, as the next project for reorienting agents. Goal: five phases in eleven cards (S1 pre-split into S1a/S1b below) — Phase 0 foundation (voice code extracted from `public/app.js`, its own WebSocket with a frozen protocol, a spoken-reply rule, timing), Phase 1 hands-free (always-open mic, Silero speech detection, end-of-turn by meaning, early transcripts), Phase 2 streaming (reply spoken while written, gapless worklet playback), Phase 3 barge-in (instant pause, confirm-or-cancel, resume after false alarms, agent told what was heard), Phase 4 tuning (defaults set from measurements). Two foundations make parallel work safe: V0-1 extracts the browser voice code first (today all of it is one block in the 4,278-line `public/app.js`, so two agents editing voice would conflict on every rebase), and V0-2 freezes the whole voice protocol including message types later cards fill in, so later lanes build against the contract, not each other's code. The main socket's one-at-a-time queue (BUG-10, `src/server.ts:1404-1410`) stays untouched; voice moves off it instead.

Parallel-working rules (these resolve the claim/ownership/wave ambiguities; they bind every card below):
- **Claim unit is the card, not this umbrella item.** This heading is the programme record and is never claimed as a whole. Each card paragraph starts unclaimed (`**Card …** [ ]`); before starting, the claimant changes that card's `[ ]` to `[~] <agent> <branch>` and pushes (WORKFLOW rule 3 applied at card level), one card per branch `agent/<agent>-<task>`. In the card's own merge PR the claimant flips its marker to `[x]` and appends the PR number. This heading becomes `[x]` only when U1 is merged and the owner device-QA below is recorded or waived by the owner.
- **Depends governs; waves are a forecast.** A card may start the moment its Depends are merged on `main`, even if its wave-mates are not ready (e.g. L1 needs only V0-1+V0-2 and need not wait for V0-3/V0-4). Only merging counts — a finished branch is not a satisfied dependency. Expected waves: wave 1 = V0-1→V0-2 (one agent, in that order) · V0-3 · V0-4; wave 2 = L1 · S1a · S1b · T1; wave 3 = B1 · B2; wave 4 = U1 alone.
- **Owns means exact files or named regions.** A claimant touches only its card's Owns list. Editing a predecessor's already-merged file is allowed only if no live claim owns it and the edit is recorded in the card's NOTES line; if a needed file sits under another live claim, note the need in NOTES.md instead of editing it. When two cards own disjoint regions of one file (below), each edits only its region and rebases before pushing; a conflict whose hunks are both inside the owners' regions is resolved by keeping both.
- **Shared hot files, region owners:** `public/app.js` — V0-1 owns the voice block and its handler call-sites (after it, app.js keeps only button wiring/imports and nobody adds voice code back); V0-3 owns only the `items()` user-text branch plus its new helper (disjoint region, wave-1 parallel with V0-1, rebase often); B1 owns only the mute-button wiring region (wave 3, after V0-1 merged). `shared/protocol.ts` — V0-2 owns the voice section and appends new types at the end (append-only after V0-2; no later card edits existing voice types); V0-3 owns only the `chat.submit` line (wave-1 parallel with V0-2, disjoint, rebase often). `src/ws/voice-socket.ts` — V0-2 writes it with stubs for every later section; T1 fills `turn.*`/`transcript.*`, S1a fills `reply.*`, B2 fills `playback.*`/`interrupt.*` (stubs mean wave-2/3 edits are region-disjoint). `src/server.ts` — V0-2 owns upgrade routing; L1 owns only the `TYPES` MIME table (wave 2, after V0-2 merged). `src/agent/harness.ts` instructions — V0-3 only. `src/lib/guard.ts` CSP — L1 only. `src/lib/config.ts` — V0-4 (wave 1) then B2 (wave 3), sequential waves, disjoint keys.
- **Shared docs:** NOTES.md is append-only signed lines — every agent appends its own claim/decision/merge lines and never rewrites another agent's lines (V0-3's spike findings are an appended signed block, not ownership of NOTES.md). PLAN.md: a claimant edits only its own card marker. STATE.md: each agent rewrites only its own entry. Docs conflicts on rebase are resolved by keeping both agents' lines.
- **Gates and slots:** every card's PR gate is WORKFLOW rule 5 (`npm run typecheck && npm test` on the rebased branch; the recorded container exception routes the authoritative run to CI/Docker and is never claimed as a local pass). Dev-slot checks (timing logs, service start) run only on the claiming agent's own Compose slot/project (`pi-durable-web-a` etc., ports per STATE), and only where STATE says per-agent stacks are live; if the slot is not live the timing acceptance is recorded as deferred to the owner, never faked. Production stacks (8787 canonical, 8790 this harness) are never touched; production deploys remain the owner's hand operation from `main`.
- **Device QA is an item-level gate, not a card merge blocker.** L1/B1 device criteria need a real phone/computer on speakers, which unattended agents cannot do. Cards merge on their code acceptance with device QA explicitly recorded as pending in NOTES.md; the umbrella item cannot be ticked `[x]` until the owner's QA results are recorded or waived.


- [x] V0-1 extract browser voice code from app.js (no behaviour change) — Depends: nothing — MERGED PR #508 (merge b8f6fa43ede92e798cdb38d974b376924f4a6252); full card text in archive/PLAN-2026-11-and-12.md
- [x] agent_b agent/b-voice-websocket V0-2 voice WebSocket, frozen protocol, timing — MERGED PR #518 (merge e6670caf0ff678d3f5574c324291d429d8627e56, pinned head 5246ba7264f2d47aae3ba647c55038d7d1d89a62) — Depends: V0-1, same agent, next branch — cards/V0-2.md

- [x] V0-3 spoken-reply rule, `spoken` submit, two model spikes — Depends: nothing (runs beside V0-1) — MERGED PR #516 (merge e2a480fe20431eb4b9c30d18e922d32077c2ead5, pinned head 6336eaeebe2611eb03ea7b025148678c916c79bb); full card text in cards/V0-3.md

- [x] V0-4 Smart Turn end-of-turn service + client — Depends: nothing (runs beside V0-1/V0-3) — MERGED PR #520 (merge b652c08f45e43083f69d83e7314742d0cb2a7e2b, pinned head 7194ca1b7bcf272106f445a1fb2956740015411f); full card text in cards/V0-4.md

- [x] L1 hands-free listening in the browser — Depends: V0-1, V0-2 — MERGED PR #526 (merge 60f324cc0d2d2d1907457ee506396afb715ca19b, pinned head 57038c1b08c1d54c94ca4b24b1660d075ad8088b); full card text in cards/L1.md

- [x] T1 server end-of-turn and early transcripts — Depends: V0-2, V0-4 — MERGED PR #527 (merge a53f822f6fd0bf66547629e6dd3e25737a8bcdfe, pinned head c271b30655ded16b71e40fc7b502d0d928069a90); full card text in cards/T1.md

- [x] S1a streaming speech out (server) — Depends: V0-1, V0-2, V0-3 (spike answers in NOTES) — MERGED PR #529 merge 329de67f36367b33cce6d3522b736030695fab13 — cards/S1a.md

- [x] S1b worklet audio player (browser) — Depends: V0-1, V0-2 (not V0-3 spikes) — MERGED PR #532 merge f808802d7c14ffa571d1f90ef46f0c43a346b841 — cards/S1b.md

- [ ] (found while working) Delegate background-run report lost across a context fold + delegate_wait registry miss (2026-12-19, ~5 rounds): a background reviewer finished (child chat 167114) but only a finish notice posted - no verdict body in the transcript; delegate_wait by run id and by conversation id both returned 'no background delegate run in this chat', before and after the finish notice. A foreground retry then hit turn_limit; a narrow retry succeeded. Reproduce: launch a background delegate, fold context, then delegate_wait. Fix belongs in src/extensions/delegate/: background results must survive folds and finished runs must stay findable by run id.
- [~] agent_c agent/c-voice-b1 B1 barge-in in the browser — Depends: L1, S1a, S1b, T1 — cards/B1.md

- [ ] B2 barge-in on the server — Depends: L1, S1a, S1b, T1 — cards/B2.md

- [ ] U1 tune defaults from measurements — Depends: wave 3 (B1, B2 merged) — cards/U1.md

Needs the user: (1) Device QA for L1/B1 (real phone/computer on speakers, incl. the L1 speaker self-interruption test and the `echoCancellation:"all"` outside-Chrome check) — unattended agents cannot perform it; cards merge with it recorded pending, but the umbrella item stays unticked until the owner records results or waives them. Everything else above is decided: Silero adoption and Smart Turn compose placement are owner decisions of 2026-12-18 recorded on L1/V0-4.

## MCP-RESTART remove/add/stopAll during an in-flight restart can orphan-install [x] MERGED PR #524 (merge 10c49a9f4bc1103fb2cdcb9be6caef8aca5bf2e2, pinned head 7a3ac94ebc21797cfd930b26f54e21dcd38dc429)

Found while working on WS1 (final pre-merge reviewer LOW, 2026-12-18); claimed 2026-12-19 via `agent/shared-claims` (`docs/agents/CLAIMS.md`).

Depends: nothing.
Needs: decided — join-or-cancel: the entry points join the in-flight start, and a superseded generation must never install (identity guard), so no orphan extension or runner process survives removal, replacement or stop. `retryAfterRestart` already refuses to retry a removed server (fresh live gone) and builtins cannot be removed, so exposure is mcp.json servers removed in the exact seconds a restart runs.
Build:
- `src/integrations/mcp.ts`: (1) in `startOne`/`startBuiltin`, after the connect await, if `this.live.get(name) !== live` the generation was superseded/removed mid-start: skip `registry.install` and ready marking, close `live.client` if set, and issue runner `stop` by name only when no replacement live exists for that name (the replacement owns the runner name); same discard on the error path. (2) `remove()`/`add()` await `restarts.get(name)` (settled, errors swallowed) before `stopOne`; `stopAll()` joins per name over the union of `live` and `restarts` keys, then stops each.
- Tests (`tests/mcp-restart.test.ts`, fake runner whose `start` reply is held pending): remove mid-restart → after the held start settles, no extension for the server is installed and the runner saw a stop for it; add/replace mid-restart → exactly the new generation installs; stopAll mid-restart → nothing installs or stays ready after settle.
Acceptance: the three new tests pass; targeted MCP tests (`mcp-restart`, `runner-mcp`, `mcp-ws`, `mcp-config`, `mcp-http`) green; `npm run typecheck` exit 0; full suite vs baseline at claim time (2025 = 1967 pass / 22 known container fails / 36 skipped); independent reviewer APPROVE on the diff.
Owns: `src/integrations/mcp.ts`, `tests/mcp-restart.test.ts`.

## (found while working) Bash-sandbox node fetch cannot poll GitHub CI — it ignores the proxy env and fails for ~13 minutes before failing over to github_read [ ]
Found 2026-12-18 during Mobile M3 CI polling (agent_a): `node -e fetch(api.github.com...)` from bash failed every poll (`fetch failed`, undici does not use HTTP(S)_PROXY env) while git fetch and the github_* tools worked; the loop burned ~13 min before the lead fell back to github_read check-runs. Repro: in a chat container bash, `node -e "fetch('https://api.github.com').then(r=>console.log(r.status))"`. Fix belongs to the harness bash tool/sandbox env (make node fetch honour the egress proxy, or document that bash has no direct egress and CI polling must use github_read). Workaround used: github_read commits/<sha>/check-runs.

## (found while working) Arch PR8-proper formatter half [ ]

Split out by WF-2 (2026-12-19, agent_a) from the Consistency/Architecture umbrellas: the Dec-15 series "Later in series" line left "PR8 docs/agents split + formatter/CI" with the docs split DONE early in PR #427 (merge 8529af85f98e049e9f902f6362b70d2464cadb7d) and "formatter/CI half remains for PR8 proper". Verified 2026-12-19: CI half exists (`.github/workflows/ci.yml`); no formatter is configured (`package.json` has no prettier/biome/dprint dependency or script). Never carded with Depends/Build/Acceptance — needs an owner card if wanted; not claimed by WF.

## (found while working) PR #486 falsely ticked MERGED on main [x] MERGED PR #486 (merge 3c44b5f124163e681681b2ab2e71b3ab134880e9, pinned head 88b68742d6a037e688a8bf4b1c9e9316eeeac965)

Resolved 2026-12-19 by agent_a at the user's request ("merge it properly"): origin/main (c2bb69c, incl. WF PRs #510/#511) was merged into agent/a-gui-audit (merge 19f3961; the 9 public/app.js conflict hunks resolved by transplanting the GUI fixes onto main's newer structure — union imports, !isUnfiled menu guards, draggable=!searching, direction-aware drop splice, rename dirty-guard, reportSaveError catches; gear/pin row buttons stay removed per main's 2026-12-18 redesign). Gates on the merged tree: typecheck exit 0; targeted GUI areas 163/163 pass; full suite 2020 tests = 1962 pass / 22 fail (known container set) / 36 skipped; CI `test` + `compose-config` success; independent reviewer APPROVE (no findings). PR #486 merged to main with merge commit 3c44b5f124163e681681b2ab2e71b3ab134880e9 (verified ancestor of origin/main), so the gui-audit code is now on main via #486. This supersedes the earlier false tick ("merge 0f1182b…" via closeout PR #488 — no such object); the archived tick in docs/agents/archive/ is left untouched.

## Billion-context BC-P2 defer items [ ]

**BC-P2 defer:** block ops retire/restore/rewrite, acp_cache report, rich acp_status ranges, decompress extras/media refs, packs/surface-config. Do-not-translate list in the NOTES audit entry (wire codecs, persist/sync/rebuild, panel/handoff, lanes, external autoFold).

(Split out by WF-3 2026-12-19, agent_a, from the [x] DONE drift-audit section archived in docs/agents/archive/PLAN-2026-11-and-12.md; these defer items were never carded with Depends/Build.)
## Bug E follow-up: reporter-side hold for idle-arrival-after-Stop [ ]

Follow-up (unchecked, not PR5): [ ] reporter-side hold for idle-arrival-after-Stop (stopped-getter in DelegateToolOptions wired src/harness.ts ~:156 + reporter sleep-park, woken by Deliver now).

(Rescued by the WF independent reviewer, Finding 1 (2026-12-19): this follow-up sat inside the [x] MERGED PR #385 Bug E section archived by WF-3 (docs/agents/archive/PLAN-2026-11-and-12.md:315) and was absent from kept PLAN. Still undescribed in code — `DelegateToolOptions` (src/extensions/delegate/tool.ts) has onChildCreated/timeoutMs/maxSubagents only, no stopped-getter (verified 2026-12-19). Needs a card with Depends/Build/Acceptance before claiming.)

## (found while working) Spoken queued-card preview shows the raw [Voice] marker [ ]

Found 2026-12-19 by the V0-3 independent reviewer (LOW, latent): `handleSubmit` marks spoken text before queueing (`src/ws/handlers-chat.ts:27`), so while a spoken message waits busy, the queued-card preview (`public/views/steer-view.js:47`, rendered `public/app.js:750`) and the failed steer-now composer restore (`src/ws/handlers-chat.ts:85`) would display the raw `[Voice]` line; the model side is correct (the marker survives drain and steer-now resubmit). Latent because no client sends `spoken: true` yet (typed-only today). Fix must be display-side only: stripping inside `queuedMessages` would corrupt `queuedSteerNowText`'s resubmit text (`src/agent/steer.ts:80-85`). Natural home is S1a (first spoken sender); needs a card with Depends/Build/Acceptance before claiming. V0-3 does not fix it (outside its Owns list). Fixed in S1a (PR #529, merge 329de67): display-side stripVoiceMarker in steer-view queuedPreview + restoredComposerValue; server resubmit text untouched.

## (found while working) Agent prompt points at docs/WORKFLOW.md; AGENTS.md holds no structural rules [ ]

Found 2026-12-19 by agent_c reorienting on L1 (cost ~10 min + one wrong-path read): the agent_c system prompt says "Read AGENTS.md at the repo root, then STATE/PLAN and docs/WORKFLOW.md" and describes AGENTS.md as holding "the codebase's structural rules: where new state, messages and files go". In this checkout the workflow file is docs/agents/WORKFLOW.md (docs/WORKFLOW.md does not exist), and AGENTS.md is the gitignored local copy of the agent prompt itself (290 lines of operating instructions; grep for voice/public/CSP/serving rules finds nothing — the serving authority is the comment at src/server.ts TYPES). Fix: correct the prompt paths (docs/agents/WORKFLOW.md) and either add the structural rules to AGENTS.md or point the prompt at where they actually live (README/docs). Outside-repo fix (host prompt), recorded here per the friction rule.

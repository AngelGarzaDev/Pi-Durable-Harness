# Bug: Orphan tool result reaches the provider and bricks the chat (Meta 400 on every retry)

- **Status:** fixed 2026-12-18 — merged PR #483 (merge 11ea3f4, CI test+compose-config success at pinned head e283419); regression tests in tests/bc-search-nudge.test.ts
- **Reported:** 2026-12-18 by user (a previous conversation in this app stopped working; new chat)
- **Severity:** high — every later request fails identically and the model cannot run compress to recover, because its request never goes through
- **Area:** billion-context request hook (`src/extensions/billion-context/nudge.ts`), pi-ai `transformMessages` (installed dependency, not edited)
- **Fixed in:** PR #483 (merge 11ea3f4), branch agent/b-orphan-tool-result

## Symptom

User report, verbatim: "A previous conversation stopped working. It's context reached 100 percent. When I told it to continue, I got this message: The model returned an error: meta API error (400): {"code":null,"message":"No function call found for function call output with call_id 'call_01a2888a791870e1a6d872a3e9c8203c'","param":"call_id","type":"invalid_request_error"}. Send your message again to retry."

"Send again" never helps: the rebuilt request is deterministic, so the same orphaned function_call_output is sent every time.

## Evidence

- Pi Durable core derivation sanitizes stored splits before hooks (`contribute` drops error/aborted/deferred assistants; `orderToolResults` drops unmatched results) — node_modules/@earendil-works/pi-durable/dist/harness/context.js. But generation applies `beforeRequest` hooks AFTER that derivation and does not re-order (generation.js:141-156), and billion-context's hook transforms (elide, emergency valve, tagging) run there.
- pi-ai's conversion is the unguarded last step: `transformMessages` synthesizes results for orphaned calls but pushes every toolResult unconditionally, and skips error/aborted assistants entirely (node_modules/@earendil-works/pi-ai/dist/api/transform-messages.js second pass). Cross-model replay additionally renames a Responses call id `call|item` -> `call_item` for providers outside its allowed set (Meta included) while a bare stored result id stays bare (openai-responses-shared.js normalizeToolCallId).
- Both mechanisms reproduced locally against the installed transformMessages: (A) an error assistant carrying a call is skipped and its result is emitted alone; (B) call `call_01a2888a791870e1a6d872a3e9c8203c|fc_item1` vs bare result `call_01a2888a791870e1a6d872a3e9c8203c` yields a wire function_call_output naming exactly the reported bare call_id, with no matching function_call.
- Fold-time prevention cannot repair already-created splits or divergent stored ids: `planFold` (folds.ts) protects new folds only, its closure skips unpaired results, and no production code validated pairing at request-build time. The ported tool-pairs.ts/turn-integrity.ts helpers were never wired into production (tests only; also docs/agents/NOTES.md "Ported-but-not-wired").
- Aggravating history: the emergency valve could itself orphan results until its 2026-12-17 hasToolCall fix (docs/bugs/emergency-truncate-elides-tool-call.md, fixed on main). A production instance still running a pre-fix build reproduces "at 100% context, every retry fails" directly; the valve is view-only, so updating the app already un-bricks that variant. Reviewer nuance (2026-12-18): on the current generation path, core ordering drops divergent stored results (mechanism B shape) before hooks ever see them, so B needs a hook transform or an older build to reach the wire — the guard's reachable value today is closing the post-ordering gap (hook-created orphans, future transforms) rather than repairing stored divergence the core already drops. It is defense-in-depth at the last app-controlled gate either way, and it makes the brick impossible from any single upstream transform.

## Cause / open suspects

No final pairing check existed between the last app-controlled transform (the billion-context beforeRequest hook) and pi-ai's wire conversion, and pi-ai's conversion has no orphan-result guard. Which upstream event created the reported chat's divergence (pre-fix valve build vs stored bare/full id divergence) cannot be determined without inspecting that chat's live stored entries, which agents must not touch; the fix covers both shapes regardless of origin.

## Verification plan

Unit tests for the new guard (tests/bc-search-nudge.test.ts, "OR2 pairing guard"): paired result passes untouched; orphan dropped; bare/full id divergence rewritten to the call's exact id in both directions (using the reported call_id); error-assistant-anchored, pre-call, duplicate, and id-less results dropped. Full suite + typecheck (CI; local tsgo panics without /proc in this container).

## Resolution

2026-12-18 (agent_b): `dropUnpairedToolResults` in src/extensions/billion-context/nudge.ts runs last in the billion-context beforeRequest hook, after elision and the emergency valve (and the hook's change detection now also fires on length change). It drops view-only results with no earlier non-error/aborted matching call (exact id or Responses call|item prefix), rewrites prefix-only matches to the call's exact id, and drops duplicates. Transcript/storage is never rewritten. Regression tests added; see PLAN OR1-OR3.

## Related work

PLAN.md top item "Orphan tool result after context full: Meta API 400" (OR1-OR3), branch agent/b-orphan-tool-result.

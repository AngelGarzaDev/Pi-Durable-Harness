# Bug: Agent output devolves into raw tool-call syntax shown as assistant text

- **Status:** open — investigated 2026-12-20 (agent_b); mechanism identified, guard not built (needs a decision, see PLAN item)
- **Reported:** 2026-12-20 by user (chat transcript excerpt: repeated codemode invocations, `atem:` XML fragments, duplicated script bodies, garbled token tails such as `bregeiro-new>`)
- **Severity:** medium — the affected chat stops making progress and the raw syntax is replayed into every later request, so it tends to worsen instead of recovering
- **Area:** provider streaming / assistant-message handling (`src/agent/*`, pi-ai provider APIs), codemode (`src/agent/harness.ts` funnel), billion-context view transforms (`src/extensions/billion-context/nudge.ts`)
- **Fixed in:** —

## Symptom

In long, tool-heavy runs the assistant's visible output degenerates: instead of prose plus properly executed tool calls, the transcript shows raw tool-call syntax as plain text — Anthropic-style `atem:` invoke/parameter XML, and codemode inner JavaScript (`const r = await tools.bash(...); return r.output`) presented as prose rather than executed. Fragments repeat with small variations and eventually garble. Nothing executes, so the turn produces no tool result and no real progress, and the same raw syntax is then part of the history sent back to the model on the next request.

## Evidence

- **Block type is decided by the provider, not by text content.** In pi-ai's Anthropic API (`node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js:619-672`), a `text` content block streams as `text_start`/`text_delta` and a `tool_use` block as `toolcall_start`/`toolcall_delta` — by the API's block type, never by parsing the characters. Structured `tool_calls`/`function_call` handling is likewise native in `openai-completions.js:381` and `openai-responses-shared.js:444`. A grep for `atem`/`antml`/`<invoke`/`function_calls` across `src/`, `public/`, and pi-ai's `dist/api/*.js` finds no text-mode tool-call parser anywhere.
- **The app renders stored blocks faithfully.** `public/app.js:353-365` (`items()`): `text` blocks become assistant prose rows; `toolCall` blocks become `call <name>` rows with JSON arguments. Raw syntax seen as prose is therefore a `text` block in the stored message — the model emitted it as text, and no layer reinterpreted it.
- **No detector or stripper exists.** No path in `src/` or `public/` recognizes assistant text resembling tool syntax (verified again 2026-12-20 by an oracle subagent with exact-pattern greps; generic Markdown/DOMPurify and voice-phrase tag stripping are cosmetic only and never touch stored messages). A leaked fragment is stored verbatim and replayed to the provider as prior assistant text on every later request.
- **Codemode doubles the syntax levels.** A codemode-on chat is offered only the funnel (`src/agent/harness.ts:225-226,293`: codemode + parked tools), so real tools exist only as `tools.<name>(...)` JavaScript *inside* the `code` argument of an outer native codemode call (pattern: `tests/codemode.test.ts:362-388`; prompt section built by pi-durable's codemode extension, `node_modules/@earendil-works/pi-durable/dist/codemode/codemode.js:78-94`). The model must keep two nested tool syntaxes straight; NOTES already record the failure mode nearby: "direct `github_open` tool calls earlier in this chat generated malformed duplicate invocations that never landed" and a codemode write "containing unescaped backticks also failed fast" (`docs/agents/archive/NOTES-2026-12d.md:120-121`, `docs/agents/NOTES.md:148,158`).
- **Prior incidents are adjacent, not identical.** Full-text searches of `docs/` and `src/` find no earlier report of a model emitting tool syntax as text. The closest documented faults degrade tool *pairing/delivery* under context pressure — emergency truncation eliding a tool-call message (fixed, `docs/bugs/emergency-truncate-elides-tool-call.md`), orphan tool results bricking cross-model replay (fixed, `docs/bugs/orphan-tool-result-bricks-chat.md`), compress boundary failures (fixed, `docs/bugs/compression-tool-range-boundary-failures.md`) — none involves the model producing raw syntax, and none was recorded as causing it.
- **The model-facing view is full of XML-shaped scaffolding.** Billion-context prefixes messages with `<acp ref="m00001"/>` tags (`src/extensions/billion-context/nudge.ts:187-194`, taught in `extension.ts:34`), injects `[billion-context] …` placeholders, and replaces folded ranges with plain user-text summaries (`folds.ts:310-311`). This is a plausible priming/contamination source, but no note records a model imitating it — listed as a suspect, not a finding.

## Cause / open suspects

Ranked by support:

1. **The model emits the tool call in the wrong channel (text instead of a tool block), then imitates itself.** Anthropic-style `atem:` XML is Claude's native tool-invocation shape; when those tokens land in a *text* block (the provider never reclassifies them), the app does nothing with them. The fragment joins the history as assistant text, so the next generation pattern-completes from its own raw attempt — duplicating, mutating, and garbling it. This self-priming loop is why the symptom "devolves" progressively rather than occurring once, and why there is no tool result to ground a correction.
2. **First leak is most likely in long autonomous codemode runs.** The reported excerpt is mid-implementation, many similar calls deep, using complex heredoc-in-codemode scripts — exactly where level-confusion (outer native call vs inner `tools.*` JS), JSON-escaping strain, and sheer repetition peak, and where context-pressure transforms (folds, placeholders, `<acp>` tags) are densest. Long-context degradation is well attested in this repo's notes for adjacent faults; as a trigger for channel confusion it is inferred, not proven.
3. **Provider/model switches may produce a first leak.** Chats routinely change provider/model mid-conversation (see the cross-model replay mechanisms in `docs/bugs/orphan-tool-result-bricks-chat.md`). A model less strongly trained on the serving provider's structured tool format is more likely to fall back to text-shaped calls. Unproven for `atem:` specifically — nothing in this repo's history ties the fragments to one provider.

Ruled out: the app's renderer inventing or un-structuring tool calls (rendering is faithful, above); any text-mode execution/parsing in pi-ai or this repo (none exists); prior fixed bugs directly causing raw emission (adjacent only).

## What would confirm it in a real affected chat

Inspect the stored messages of an affected chat (read-only): if the raw syntax sits in a `{type:"text"}` block, suspect 1 is confirmed; if it sits inside a genuine `toolCall` block's `code` argument, the devolution is malformed *arguments* instead and suspect 2 carries the weight. Also record: provider/model at onset, context fill/fold count at onset, and whether codemode was on. None of these is captured today.

## Verification plan

No code change is proposed without a decision on behavior for detected raw syntax: (i) execute it (new text-mode parser — a contract change), (ii) drop/replace it before replay and/or nudge the model (view-only guard in the billion-context `beforeRequest` chain, which already owns placeholder/drop transforms), or (iii) accept and document. The cheap, reversible step is detection + logging (count and sample raw-syntax text blocks per chat) so onset conditions can be correlated instead of guessed. See the PLAN item "(found while working) Raw tool-call text devolution".

## Related work

- PLAN item: "(found while working) Raw tool-call text devolution — detect, log, then decide guard behavior".
- Adjacent fixed bugs: `docs/bugs/emergency-truncate-elides-tool-call.md`, `docs/bugs/orphan-tool-result-bricks-chat.md`, `docs/bugs/compression-tool-range-boundary-failures.md`.

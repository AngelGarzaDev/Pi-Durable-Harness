# Porting billion-context to Pi Durable: design (step 1)

Status: research and proposal (2026-12-05). Phases 1-2 are built on branch agent/a-billion-context-port: BC1-BC9 (see docs/PLAN.md, docs/NOTES.md). Rules (`acp_rule`, entry-replayed `bc.rule`/`bc.rule.remove`, injected by the nudge hook) and protected `compress`/`acp_rule` exchanges landed 2026-12-11 (amended 2026-12-16 on agent/b-compress-aging: compress protection ages out beyond the newest 3 exchanges per upstream #4348, and protected entries are carved out of fold ranges instead of refusing them; `acp_rule` stays always-protected) on agent/a-pi-deps-extensions-audit (upstream semantics verified against ranxianglei/billion-context `kernel/src/rules.ts` + `protected.ts`; upstream `acp_rule` is text reminders, not range protection). The BC-P0/P1 upstream-audit batches then landed 2026-12-16 (PR #441: end-snapping + no-op success, standing section + richer nudge, per-message ref tags, suggested folds + nudge cadence, configurable protection + turnAligned, lone-surrogate scrub + emergency valve, fold-summary search indexing, CCR `acp_retrieve`, tiers/refold; PR #446: protection settings UI). Still deferred (the BC-P2 list in docs/agents/PLAN.md): block operations (absorb, retire/restore/rewrite — including upstream bN block ids, which this port does not translate), cache report, rich acp_status ranges, decompress extras/media refs, packs/surface-config; automatic folding (upstream autoFold) is on the do-not-translate list.
Upstream pin (2026-12-16): ranxianglei/billion-context @ cefa0eb — billion-context 0.1.219, acp-kernel 0.0.229. Tracking: shallow-clone upstream to a scratch dir outside the repo, diff kernel/src file list and exports vs src/billion-context/, skim CHANGELOG.md since the pinned date, record drift as items in docs/agents/PLAN.md, then bump this pin. Cadence: monthly, on upstream release, or whenever folding misbehaves in prod. Port by hand with tests; never copy the scratch tree in (the Durable entry model differs from upstream's message/SQLite model). Remaining deferred items are tracked as BC-audit items in PLAN (P0 boundary snapping/no-op success, standing prompt + real nudge, per-message ref rendering; P1 recommendation cadence, configurable protection + turnAligned, quick wins, tiers/refold, absorb/CCR; P2 block ops/cache report/rich status).

Update 2026-12-11: the Pi Durable family is now at 1.9.1 in `package.json` (mostly `^1.9.1`; pi-mcp exact) (the 1.6.0 citations below are as-originally-written). Rules + protection landed per the Status paragraph above.
Sources: Pi Durable 1.6.0 README and `dist/**/*.d.ts` in `node_modules/@earendil-works/pi-durable`;
billion-context 0.1.218 (MIT, github.com/ranxianglei/billion-context), cloned read-only to /tmp/bc.

## 1. What Pi Durable recommends for extensions

Source: pi-durable README "Extensions" and "Hooks", and `harness/types.d.ts` (`GenerationHooks`).

- An extension is `defineExtension({ name, tools?, sections?, hooks?, wraps?, tasks? })`, installed in a
  registry the process owns: `registry.install(ext)`. Install the same name again to replace it in place.
- Conversations store extension **names**, not code. By default every conversation selects every installed
  extension. Per chat: `configure(tx, id, { extensions: { add | remove | [list] } })`.
- Tools: `defineTool({ name, description, parameters, structuredOutputSchema?, replay?, execute(args, api, context) })`.
  Results have three channels: `output` (model), `structuredOutput` (programs), `details` (UI). Replay-safe
  flag matters after a crash. A tool can return `usage` and `control: { terminate: true }`.
- Sections: `section(name, () => text, { tag })` add to the system prompt per request.
- Hooks: `hook(GenerationTask, {...})` and `hook(ToolTask, {...})`. The hooks that matter here:
  - `beforeRequest({ messages }, api, ctx) => { messages }` replaces the messages of ONE request only.
    The transcript is never rewritten. This is the natural place to show folded ranges as summaries.
  - `beforeProviderRequest` (provider body), `afterResponse`, `onYield`, `afterTools`, `afterRun`.
  - `afterTool` (replace a tool result), `beforeTool` (block, rewrite, or park the call).
- Hooks read committed state through `api.snapshot()`, `api.entry()`, `api.entries()`; they never see
  compaction change raw history.
- Per-conversation state: `defineDoc<T>({ kind, version, scope: "conversation", history, fork, initial, checkpointWhen })`,
  committed with `tx.doc(Doc, id)` inside `root.commit(...)`. Fork behaviour is set per doc (`fork: "initial" | "current" | "asOf"`).
- Compaction is built in (`pi.compaction` entry). It is a different mechanism from billion-context folding:
  it replaces the old prefix with one summary, while billion-context folds arbitrary ranges and keeps them restorable.
- Code mode exists (`@earendil-works/pi-durable/codemode`), plus tool-search for deferred tools.
- Existing durable-web extensions follow the same pattern: `src/review.ts` (`reviewExtension`, `hook(GenerationTask, { onYield })`),
  `src/keep-going-hook.ts`, `src/ask.ts`, `src/mcp.ts` (one `defineExtension` per MCP server), `src/github-read.ts`.

Rule of thumb for this port: a billion-context feature becomes one extension (tools + section + `beforeRequest`
hook + one `defineDoc` for the fold state). It does not need a proxy.

## 2. How billion-context works (what we port)

Pi-specific glue (`src/agent/pi.ts`, 2236 lines) is mostly proxy plumbing: it fetches a tool manifest from a
local proxy, forwards tool calls to it, registers slash commands (`/acp`, `/acp-cache`, `/acp-rule`),
and reroutes the model's HTTP traffic through the proxy. That plumbing does NOT port: Durable owns the
model call and the transcript.

The engine is `kernel/` (`acp-kernel`, about 19,100 lines of TypeScript). The parts that matter:

| Piece | Where (in /tmp/bc) | Port meaning |
|---|---|---|
| Tool surface `compress`, `decompress`, `search_context`, `acp_status`, `acp_cache` | `kernel/src/compress-tools.ts` (960 lines) | Tool definitions and prompts; reuse the schemas and text |
| Range parsing `parseCompressInput`, `parse-compress-input.ts` (1022 lines) | kernel | Reuse as is (pure) |
| Fold engine `compress.ts` (2866 lines), `segment.ts`, `boundaries.ts`, `unit-projection.ts` (1383) | kernel | The core. Works on a message array plus refs; port to a pure module |
| Refs `m00001`-style ids: `refs.ts`, `render-refs.ts`, `<acp tokens time>mNNNNN</acp>` tags | kernel | Needed: the model cites refs. Durable has entry ids, so map them to stable mNNNNN per conversation |
| Store of folded originals, `decompress.ts`, `ccr.ts` (retrieve), `content-store.ts` | kernel | Store originals in a Durable doc or the runner workspace; durable-web already has storage |
| Tool-pair integrity `tool-pairs.ts`, `turn-integrity.ts`, `reasoning-pairs.ts` | kernel | Must hold: never fold half a tool call pair |
| Protection `protected.ts` (813), `prune.ts`, `hide-consumed.ts` | kernel | Phase 2 or later |
| Block ops `acp_retire`, `acp_restore`, `acp_rewrite`, `absorb` | kernel, opt-in | Phase 3 (opt-in upstream, so low priority) |
| Cache report `/acp-cache`, `cache-report.ts` (766) | kernel | Depends on the proxy's wire view; Durable exposes usage per request. Phase 3 or drop |
| Rules `acp_rule`, `rules.ts`, `compression-rules.ts` | kernel | Phase 2 |
| Proxy wire adapters `wire/`, `prepare-*`, lanes, msgid pinning, envelope | src/ | Not ported. Durable builds the request itself |

Mechanics a port must keep (from the README and code):
1. Each model request sees the history with ref tags. Folded ranges appear as their summary, not the original.
2. `compress` takes a range of refs (`m00150–m00220`) plus a summary, stores the original, replaces the range in the view.
3. `decompress` restores a range. `search_context` searches summaries and visible messages.
4. `acp_status` reports usage and which ranges can still be compressed.
5. Folds must be deterministic per conversation so the provider's prompt cache keeps hitting.
   The upstream reports 96–99% cache hits; a port that rewrites earlier messages each request loses that.

## 3. Proposed mapping onto Durable

- One extension `billion-context` (`src/billion-context/`), installed in `registry.install()` and selected
  per chat (default off, matching the review and keep-going settings pattern), or on by default if the user decides.
- `defineDoc` `bc.folds` (kind `bc.folds`, version 1, `history: "latest"`, `fork: "asOf"`): fold list
  `{ from, to, summary, tokens, originalRef }`, plus the ref table `entryId -> mNNNNN`.
  `fork: "asOf"` so a fork sees the folds it had at its entry (matches the upstream "derived sessions inherit" behaviour).
- Originals: keep them in the Durable entries (they are never removed), so a decompress reads
  `api.entry()` / `api.entries()`. No second store needed.
- Tools `compress`, `decompress`, `search_context`, `acp_status` (`defineTool`), with the kernel's schemas and
  description text. Each returns `structuredOutput` and `details` for the UI. `replay: "safe"` only if
  the fold write is idempotent (it is keyed by range, so likely yes).
- Section: the kernel's prompt text (`buildAcpTagsOnlyPrompt` and friends), added only when the extension is selected.
- Hook `hook(GenerationTask, { beforeRequest })`: read the fold doc with `api.snapshot()`, build the view
  (summaries in place of folded ranges, tags on every message), then check tool pairs and return `{ messages }`.
- Durable's own compaction (`pi.compaction`) must not fight this. Decide: turn off automatic compaction
  when folding is on, or let it run first.

## 4. Phased plan (proposal)

Phase 1 (MVP, one PR each):
1. Port the pure parts of kernel into `src/billion-context/` with their tests: parseCompressInput, ref parsing and rendering, range validation, tool-pair checks. Copy the MIT attribution in the file header and in README.
2. `bc.folds` doc + the `beforeRequest` view builder. Tests: a folded range shows as its summary, tool pairs stay intact, ref tags stable across requests (cache-safe).
3. Tools `compress`, `decompress`, `acp_status`, plus a tool-only test with the faux provider (the Durable examples use a faux provider; `src/testing`?).
4. Section prompt, per-chat switch in the settings bar, a turn-level notice in the transcript when a range is folded.
5. Live check with claude-haiku-5-5 (context limit at most 100000, per AGENTS.md), recorded in NOTES.

Phase 2: `search_context`, rules (`acp_rule`), protected ranges, automatic folding under a threshold.
Phase 3 (optional): block ops (retire/restore/rewrite), absorb, cache report, multi-model compression.

## 5. Risks

- The kernel is 19k lines and assumes the proxy's view (lanes, msgid pinning). Porting the fold engine without
  the wire layer may hide bugs the proxy's tests cover. Mitigation: port tests along with the code, and keep tool-pair tests.
- Ref ids: the model needs stable `mNNNNN` ids across requests. Assign them once per entry and store them in the doc.
- Cache: any change to earlier messages in the view costs a cache miss. Folds should only add at the end, same as upstream.
- Licence: MIT with an attribution requirement (upstream README "Attribution requirement (one term on top of MIT)"). Read that section before copying code.
- Durable is experimental (1.6.0). Pin it, and record surprises in docs/NOTES.md.

## 6. Decisions (user, 2026-12-05)

1. Scope: phases 1 and 2 (fold tools, search_context, rules, protected ranges, automatic folding).
2. Default: ON for every chat. The user can turn it off per chat (Durable `configure(... extensions: { remove })`).
3. Automatic compaction: REPLACED by folding. Verified in pi-durable README (Compaction, line ~744): `root.configure({ compaction: { enabled: false } }, context)` turns it off per conversation; manual `compact()` still works. Set it off per chat when folding is on (or harness-wide if we drop compaction entirely).
4. Licence: accepted. Copy MIT kernel code with an attribution header, and show the billion-context attribution with link on the app's About/Credits page or in docs (the upstream term requires it for user-facing products).
5. Block ops (`acp_retire`, `acp_restore`, `acp_rewrite`): DEFERRED to later (user, 2026-12-05). `absorb` and the cache report: not in phases 1-2; revisit with the block ops.

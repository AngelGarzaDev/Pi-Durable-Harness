# Cards CACHE: cache and cost fixes (checked at main 69ab368e, 2026-12-23)

Owner 2026-12-23: "Let's write the most certain changes to agent cards." Claim one card per branch (WORKFLOW rule 3, with the pre-claim cross-check). Recheck line numbers on your base. Each fix below was tried against the real source with stand-ins for the pi packages; it was not typechecked or run in the full suite, so treat the code as a starting point. Every card: failing test first; full gate vs the 22 known container fails, no new failures; independent reviewer; pinned CI green. No card needs a paid model call or a deploy: the owner redeploys prod by hand.

**Card CACHE-LOG — one log line per model answer with its cache use.** [ ] Depends: nothing. Not a bug, so no bug file.
Needs: `src/extensions/provider-request-log/extension.ts` 103-108 registers only `beforeProviderRequest`; it is installed for every chat at `src/agent/harness.ts` 151. pi-durable's `afterResponse(message, api, context)` hook gets the final message with `provider`, `model` and `usage` (`input`, `output`, `cacheRead`, `cacheWrite`, `cost.total`); `input` excludes cached tokens. The footer (`public/views/chat-stats-view.js` 26) averages the whole chat, so one lost cache is invisible.
Owns: `src/extensions/provider-request-log/` (new `usage.ts`, plus the hooks line in `extension.ts`); `tests/provider-request-log.test.ts` or a new `tests/provider-usage-log.test.ts`.
Build: `makeUsageLogHandler(log)` keeps the last answer per chat (model, prompt size, time from `api.now()`) and logs one line per answer:
`provider-usage chat=5 model=meta/<id> input=123 cacheRead=38552 cacheWrite=984 output=10 hit=97% cost=0.00012 gap=30s`
Prompt size = input + cacheRead + cacheWrite. Skip the line when it is 0 (errors, no usage). `gap` is the seconds since the chat's last answer, `first` for the first one. Add `cache-drop=yes` when the last prompt was at least 4,096 tokens and this cacheRead is under half of it, or `cache-drop=model-changed` when the model changed in between. Never log message text. Never throw: a missing `usage` or `cost` just skips or prints 0.
Acceptance: normal growth logs no drop; a sudden full miss logs `cache-drop=yes` with the right gap; a model switch logs `model-changed`; two chats don't share state; a zero-usage message logs nothing; the existing request log is unchanged. In NOTES, tell the owner how to read it: `docker logs <app container> | grep cache-drop`, and that a drop right after a fold is expected.

**Card CHILD-SETTINGS — re-applying settings leaves a subagent's role alone.** [ ] Depends: nothing. Bug file: `docs/bugs/settings-save-rewrites-subagents.md`.
Needs: `applyToAll` (`src/server.ts` 939) and `applyFolder` (930) call `applyChat` (279) on subagent chats too: `allConversations()` returns them, and `registerChildFolder` (99) puts them in `chatFolders`. `applySettings` (`src/agent/harness.ts` 274) then overwrites what the spawn set at `src/extensions/delegate/tool.ts` 518 and 717. Result in the test: the role prompt became AGENTS.md plus the standard text, `maxTurns` went from 50 to 200, and the removals went from `browser, delegate, keep-going` to `delegate-budget, browser`, so the subagent could start subagents again and lost its budget reminders. Its prompt start changes too, so its cache is lost. Triggers: a global settings save, an MCP server added, removed or reconnected (`mcp.onChange`, 209), an SSH host change, an AGENTS.md or folder settings save, and a folder rename.
Do NOT simply skip subagents in the two loops. `applyFolder` is also how a running subagent follows a folder rename (its `cwd`) and loses an MCP server or browser that was just switched off. A plain skip would leave it with access it should no longer have.
Owns: `applyChat` in `src/server.ts`; `applySettings` in `src/agent/harness.ts`; the `selectionForChild` export in `src/extensions/delegate/tool.ts` (132); a new `tests/child-settings.test.ts`.
Build:
1. `applyChat`: treat the chat as a subagent when `conversationIndex.get(Number(id))?.taskOwned` is true or `subagentParents[String(id)]` exists. For a subagent, look up the per-chat switches (`isVoiceChat`, `keepGoing`, `billionContext`, `delegates`) by its parent's id, falling back to its own id. Pass `child: true` to `applySettings`.
2. `applySettings`: when `child` is set, build the `remove` list as today, then call only `conversation.configure({ extensions: selectionForChild({ remove: remove.map((e) => e.name) }), cwd })` and return. Don't touch instructions, model, thinking level, compaction, `maxTurns`, `modelTools` or `contextLimits`.
3. Export `selectionForChild`. It is unchanged otherwise.
Behavior change to record in NOTES: a running or continued subagent keeps the model it started with when global settings change.
Acceptance: spawn a subagent from a parent, then run each trigger above with changed settings: instructions, model, `maxTurns` and extension selection are the same as at spawn; folder rename changes only its `cwd`; switching an MCP server off for the folder adds that server to its removals and keeps `delegate` and `keep-going` removed; a parent with folding off gives the same result; top-level chats still get every change; `delegate-tool`, `delegate-budget`, `delegate-settings`, `harness-settings`, `ws-handler-replies` suites.

**Card RULES-RESTART — a restart never drops AGENTS.md from a chat.** [ ] Depends: CHILD-SETTINGS (both change `applyChat` and `applySettings`). Bug file: `docs/bugs/restart-drops-agents-md.md`.
Needs: `effectiveInstructions` (`src/server.ts` 217) reads `folderRules.get(folder)` from memory, which is empty after a start. Only a typed message, the voice path and the folder handlers call `refresh`. Two paths apply settings before that. (a) `applyToAll`: a settings save or MCP reconnect after a restart rewrites every chat in a folder that hasn't been read yet, including chats whose agent is still working. Test result: `AGENTS RULES + location` became just the location. (b) The main chat at start-up: `await applyChat(root, root.id)` (424). The rules come back with the next typed message, so a working chat runs without them until then and its prompt start changes twice. Scheduled prompts (`submitSchedulePrompt`, 1294) don't refresh either.
Owns: `src/folders/folder-rules.ts`; `applyChat` in `src/server.ts`; the `instructions` line of `applySettings` and lines 236-237 in `src/agent/harness.ts`; `tests/folder-rules.test.ts`; one new test for the apply path.
Build:
1. `FolderRules`: remember which folders have been read or set since start. Add `async ensure(folder): Promise<boolean>`: true if already known, otherwise `refresh(folder)`, and false when that returned an error.
2. `applyChat`: call `ensure` before applying (not for subagents, whose instructions are not touched). If it returns false, pass `keepInstructions: true`, and `applySettings` leaves `instructions` out of `configure()`, which keeps the stored text. All other settings still apply.
3. Test first, then decide: `openHarness` runs `applySettings(root, models, settings)` with no options (236) and then `harness.resume()` (237), before `server.ts` 424 applies the real set-up. By reading, a main-chat run that resumes can send a request without its instructions and tools. Write a test that catches it. If it does, move the resume call to `server.ts` straight after line 424 (`openHarness` returns `harness` already), and keep the start-up order pins in `tests/bootstrap.test.ts` and `tests/bugs-2026-12-11.test.ts` true. If the test shows no such request, record that in NOTES and leave the order alone.
Acceptance: empty rules + `applyToAll` keeps AGENTS.md in the instructions; an unreadable AGENTS.md keeps the stored instructions while `maxTurns` still changes; a deleted AGENTS.md still clears the rules; one read per folder per start, not one per chat; saving AGENTS.md still applies at once; step 3 fixed or recorded.

**Card MCP-KEEP — an MCP server's tools stay listed while it restarts.** [ ] Depends: nothing. Bug file: `docs/bugs/mcp-restart-hides-tools.md`.
Needs: `src/integrations/mcp.ts`: `startOne` (215) and `startBuiltin` (310) begin with `stopOne` (366), which uninstalls the server's extension; it is installed again only after the server has connected and listed its tools. The runner stops idle servers after 120 s (`runner/mcp.ts` 49), so the next call restarts it (`retryAfterRestart`, 442), web search included. Any other chat that prepares a request in that window gets a prompt without those tools and pays full price for that one request (23,013 tokens in the Muse replay); the next request matches the old cache again. pi-durable's `registry.install` replaces an extension of the same name in place.
Owns: `src/integrations/mcp.ts` (`startOne`, `startBuiltin`, `stopOne`); `tests/mcp-restart.test.ts`.
Build: `stopOne(name, keepTools = false)` skips the uninstall when `keepTools` is true. `startOne` and `startBuiltin` pass true. In both `catch` blocks, after the superseded check and before `status.state = "error"`, uninstall `live.extension` (uninstall works by name), so a failed restart still removes the tools. `remove`, `add` with replace, `stopAll` and the ssh host path keep calling `stopOne(name)` as today. A call made with the old tool during the restart joins it through `retryAfterRestart`, as today.
Acceptance: with a gated start (`startGate` in the test file), the server's tools are in `registry.snapshot()` during the whole restart, and names, descriptions and order are the same before and after; two calls during one restart both succeed; a failed restart leaves no tools; remove, stopAll and a remove during a restart leave no orphan; all existing `mcp-restart`, `mcp-http`, `mcp-ws`, `portal-mcp` tests pass unchanged.

**Card ANSWER-CAP — long subagent answers reach the parent.** [ ] Depends: nothing. Bug file: `docs/bugs/delegate-answer-hidden-by-elision.md`.
Needs: `DELEGATE_MAX_ANSWER_CHARS = 12000` (`src/extensions/delegate/tool.ts` 47). `capAnswer` (202) cuts to that and adds a line of about 60 characters. `CCR_ELIDE_CHARS = 12000` (`src/extensions/billion-context/nudge.ts` 122) hides tool results over 12,000. So every cut answer (12,062 characters in the test) is replaced with a placeholder, and the parent needs another round to read it. This costs rounds, not cache.
Owns: that constant; one test in `tests/delegate-tool.test.ts`.
Build: set it to 11500, with a comment saying it must stay below `CCR_ELIDE_CHARS` with room for the closing line.
Acceptance: a test passes a 15,000 and a 900,000 character answer through `capAnswer` (or the foreground path) and `elideLargeToolResults`, and the parent sees the text, not a placeholder; an answer of 11,400 characters is unchanged; the test fails if either constant changes so that they collide again.

**Card NOTE-MARKER — billion-context notes no longer defeat Claude's cache.** [ ] Depends: nothing. Claude models only; Muse and OpenAI requests must not change. Bug file: `docs/bugs/note-takes-claude-cache-marker.md`.
Needs: `billionContextHooks.beforeRequest` (`src/extensions/billion-context/nudge.ts` 394) adds a request-only `[billion-context]` user message at the end whenever a fold, a saved rule or a compress nudge is active. pi-ai puts Claude's `cache_control` on the last block of the last user or system message, which is then the note. Claude saves its cache only at that marker, and the note isn't there on the next request, so the conversation is never read from cache. Replay of 45 rounds: hit rate 32.8% after one fold and 19.7% with one rule, against 96.0% with neither. `[delegate-budget]` notes (`src/extensions/delegate/budget.ts`) have the same shape. Anthropic's rules: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
Owns: new `src/extensions/billion-context/cache-marker.ts`; the hook object in `nudge.ts` (394) and its header comment (3), which says the note is cache-safe; new `tests/cache-marker.test.ts`.
Build: add `beforeProviderRequest: ({ payload }) => { const next = moveCacheMarkerOffNotes(payload); return next === undefined ? undefined : { payload: next }; }` beside `beforeRequest`. The hook runs before message-thread preparation. The helper that passed the replay:
```ts
type Rec = Record<string, unknown>;
type Msg = { role: string; content: unknown };
const NOTE = /^\[(?:billion-context|delegate-budget)\] /;
const MARKABLE = new Set(["text", "image", "tool_result", "tool_addition", "tool_removal"]);
function firstText(m: Msg): string {
	const b = Array.isArray(m.content) ? (m.content[0] as Rec | undefined)?.text : m.content;
	return typeof b === "string" ? b : "";
}
const isNote = (m: Msg) => m.role === "user" && NOTE.test(firstText(m));

/** Moves Claude's cache marker from a request-only note to the last block before it. Undefined = leave the body alone. */
export function moveCacheMarkerOffNotes(payload: unknown): unknown | undefined {
	const messages = (payload as { messages?: unknown } | null)?.messages;
	if (!Array.isArray(messages)) return undefined;
	const at = (messages as Msg[]).findLastIndex((m) => Array.isArray(m.content) && m.content.some((b) => (b as Rec)?.cache_control));
	if (at < 1 || !isNote(messages[at])) return undefined;
	let to = at - 1;
	while (to >= 0 && (isNote(messages[to]) || (Array.isArray(messages[to].content) && messages[to].content.length === 0))) to--;
	if (to < 0) return undefined;
	const target = messages[to] as Msg;
	const blocks: Rec[] = typeof target.content === "string" ? [{ type: "text", text: target.content }] : [...(target.content as Rec[])];
	const last = blocks.at(-1);
	if (!last || !MARKABLE.has(String(last.type))) return undefined;
	const marker = (messages[at].content as Rec[]).find((b) => b.cache_control)!.cache_control;
	blocks[blocks.length - 1] = { ...last, cache_control: marker };
	const next = [...messages];
	next[to] = { ...target, content: blocks };
	next[at] = { ...messages[at], content: (messages[at].content as Rec[]).map(({ cache_control: _drop, ...b }) => b) };
	return { ...(payload as Rec), messages: next };
}
```
Don't change the note's text or when it is sent.
Acceptance: with a note last, the marker is on the block before it and the number of markers is the same; also with pi-ai's empty trailing `system` effort message, with two notes, and with a plain-string message before the note; a body with no marker is returned untouched; a real user message that only mentions `[billion-context]` is not treated as a note; `bc-*` suites unchanged. Owner check after redeploy, only when next using Claude: in a chat with one saved rule, CACHE-LOG's `cacheRead` should grow each round instead of staying flat.

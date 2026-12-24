# Bug: An MCP restart hides the server tools for one request

- **Status:** fixed 2026-12-24 — merged in PR #656 (merge 4a3f5e30c6b725e68d795e4ec1d7ee921cb00637, pinned head c5c9f142199b652d830e0c71dc5268ab361b67f6; CI test+compose-config success). Verified by the MCP-KEEP tests in tests/mcp-restart.test.ts (5 new), acceptance suites 37/37, and full npm test 2416 = 2358/22/36 exact baseline.
- **Reported:** 2026-12-24 by agent_b (CACHE card MCP-KEEP checked at main 69ab368e on 2026-12-23, docs/agents/cards/CACHE.md)
- **Severity:** low — one request per restart loses the MCP tools from its prompt and pays full price; no wrong results, and the next request re-caches.
- **Area:** src/integrations/mcp.ts (startOne, startBuiltin, stopOne); runner idle-stop behavior in runner/mcp.ts
- **Fixed in:** PR #656 (merge 4a3f5e30c6b725e68d795e4ec1d7ee921cb00637)

## Symptom

The runner stops idle MCP servers after 120 s, and the next call restarts one lazily (retryAfterRestart, WS1). During that restart window the server tools vanished from the registry: any other chat preparing a request in the window got a prompt without those tools (web search included) and paid full price for that one request (23,013 tokens in the Muse replay per the card check); the next request matched the old cache again. pi-durable registry.install replaces an extension of the same name in place, so keeping the previous generation installed during the restart is safe.

## Evidence

Card check at main 69ab368e, plus gated tests added on this branch: holding the runner start reply (startGate in tests/mcp-restart.test.ts) while a restart is in flight showed registry.snapshot() without the server tools before the fix. The 4 new MCP-KEEP tests were red on the pre-fix code (15 existing tests still passed) and green after it.

## Cause

startOne (src/integrations/mcp.ts) and startBuiltin began with stopOne(name), which uninstalled the previous generation extension from the registry before reconnecting and listing tools. The new generation was installed only after a successful connect and listTools, leaving a listing gap for the whole restart.

## Fix

- stopOne(name, keepTools = false): keepTools skips only the registry.uninstall; the live-map delete, client close and runner stop are unchanged. remove, add (replace), stopAll and the ssh host path keep the default uninstall.
- startOne and startBuiltin pass keepTools = true, so the previous generation stays installed and listed during the restart and is replaced by name when the new generation installs.
- Both catch blocks, after the superseded check and before status.state = "error", uninstall live.extension inside try/catch. live.extension is the not-yet-installed new generation; uninstall works by name, so this removes the kept previous generation and a failed restart leaves no tools listed.

Calls made with an old tool during the restart still join the restart through retryAfterRestart as before; only prompt-time listing changed.

## Verification

- tests/mcp-restart.test.ts MCP-KEEP tests (4 new): builtin tools stay listed with identical names, descriptions and order during and after a gated restart while two concurrent calls succeed through one coalesced restart; a failed builtin restart removes the kept tools and reports status error; the same two pins for an mcp.json stdio server through the startOne path.
- Acceptance suites: mcp-restart + mcp-http + mcp-ws + portal-mcp = 37/37 pass, exit 0. Existing remove/add/stopAll-during-restart and boot-discard tests pass unchanged.
- Full npm test: 2416 tests = 2358 pass / 22 fail / 36 skipped — exactly the known container baseline, no new failures. A recovery test (next call after a failed restart recovers and relists the tools) was added per reviewer LOW-2; mcp-restart suite is 20/20.

## Resolution

- 2026-12-24 — merged in PR #656 (merge 4a3f5e30c6b725e68d795e4ec1d7ee921cb00637, pinned head c5c9f142199b652d830e0c71dc5268ab361b67f6, CI test+compose-config success; merge and pinned head verified ancestors of origin/main). Independent reviewer verdict APPROVE-WITH-NOTES (recorded first in docs/agents/NOTES.md, 2026-12-24). Lead decisions: LOW-2 recovery test added; LOW-1 (kept-listed HTTP tools error during a reconnect) accepted as card-prescribed — the retry join is stdio-only, which covers all production builtins (runner:true) and mcp.json stdio servers, with no wrong results; LOW-3 waitFor nit accepted as pre-existing. Full gate 2416 = 2358/22/36 exact baseline.

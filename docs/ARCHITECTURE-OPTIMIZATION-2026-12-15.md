# Pi Durable architecture: optimization opportunities

Dec 15, 2026 · @Ang

## Summary

The biggest gain is in the live chat view: while an answer streams, the server can rebuild and resend the whole chat up to 10 times a second, reading `settings.json` from disk 8 times for each one. Reviewed at main #410 (commit 7844845), by reading the code only, so the gains below are estimates to confirm with the measurements in the plan.

The seven optimizations, most valuable first:

1. **Send changes, not the whole chat.** Coalesce view updates and send only what changed, so a message's size follows the new text, not the length of the chat.
2. **Keep per-chat state in memory, backed by SQLite.** Removes all disk reads from the live path and replaces 15 separate stores with one table that cleans up after a chat is deleted.
3. **Cache the chat list.** Today every chat list (14 call sites) scans every conversation in the database.
4. **One watch per chat, shared by all tabs.** Today each open tab has its own watch and builds its own copy of every update.
5. **A typed request and reply protocol.** Each request gets an id, so errors land next to the action that failed.
6. **Clear module boundaries on the app side.** Handlers get their dependencies passed in, so they can be tested without starting the server.
7. **Measure before and after.** Add counters for view size, view build time and messages per second, since none exist today.

The plan is 6 PRs, starting with the measurements so every later PR can show what it saved. Items 2, 5 and 6 overlap with PRs 1 to 3 of the companion organization report and should be done together.

## Current architecture

The process split is sound and set by the security model; the cost sits inside the app process, on the path that keeps an open chat live. The browser talks to the `app` container over HTTP and one WebSocket. `app` runs the Pi Durable harness, the web server and all app state (SQLite for conversations, more than 20 JSON files for everything else). Tool calls go over HTTP with a bearer token to the `runner` container, which reaches the internet only through the `egress` proxy when a folder allows it.

**Every streamed partial rebuilds and resends the whole chat** (live view path, 5 steps per streamed commit):

1. **pi.live commit:** up to once every 100 ms while an answer streams.
2. **conv.watch callback:** each open tab has its own watch, so two tabs mean two builds.
3. **Build the view message:** reads `settings.json` from disk 8 times, walks the entries for stats and tool detail, 19 fields written out in two copies of the code.
4. **Send over the WebSocket:** carries every entry; compression is off.
5. **Browser `render()`:** `JSON.stringify` of every entry to find what changed.

While an answer streams, each step runs for every commit, and the work at each step grows with the length of the chat, not with the size of the new text. Sources: `working-watch.ts` header comment (100 ms cadence), `server.ts` 1180 to 1190 (watch and view message), `public/block-cache.js` (signatures).

## Optimization opportunities

| # | Optimization | Expected gain | Cost | Risk |
| --- | --- | --- | --- | --- |
| 1 | Send changes, not the whole chat | View message size from the whole chat to the new text; far less browser work while streaming | Medium | Medium: the browser must apply patches correctly after a reconnect |
| 2 | Per-chat state in memory, backed by SQLite | No disk reads on the live path; deleted chats cleaned up; one schema | Medium | Low with a migration and a backup |
| 3 | Cache the chat list | No full conversation scan per chat list | Low | Low |
| 4 | One watch per chat for all tabs | Work per update no longer grows with open tabs | Low | Low |
| 5 | Typed requests and replies | Errors shown in the right place; protocol checked by `tsc` | Medium | Low |
| 6 | App-side module boundaries | Handlers testable alone; startup order explicit | Medium | Low |
| 7 | Measurements | Numbers to judge 1 to 4 | Low | None |

### 1. Send changes, not the whole chat

- `working-watch.ts` notes that `pi.live` commits on every streamed partial, at up to one commit per 100 ms. The open chat's `conv.watch` callback (`server.ts` 1182) sends a full `view` message on each change.
- Each view message carries the whole watched `entries` list plus 18 other fields. Building it calls `chatStats`, `workingToolDetail` and `queuedMessages`, which walk the entries or docs, and reads `settings.json` from disk 8 times (review, keep going, billion context, delegates, thinking, explicit stop, and the chat model twice, once for the view and once for the stats).
- The browser runs `render()` on every message, and `block-cache.js` makes a `JSON.stringify` signature of every entry to decide what to rebuild.
- The WebSocket server is created without compression (`server.ts` 1051).

What to change: coalesce updates to at most one every 100 to 150 ms per chat. Send the chat's settings fields only when they change. For entries, send the ids and versions on open, then only new or changed entries, with a full resync after a reconnect or a missed sequence number. Turn on `perMessageDeflate` for large messages as a quick first step. In the browser, key the block cache on entry id and version instead of a JSON copy of each entry.

### 2. Per-chat state in memory, backed by SQLite

- 8 per-chat settings are classes that read and parse `settings.json` on every call. 6 more live in their own JSON files, and voice chats in a seventh file written from `server.ts`. Deleting a chat cleans up 5 of the 15.
- Every save is a synchronous whole-file rewrite on the server's only thread.

What to change: one `ChatStateStore` that loads once, answers from memory and writes through. Back it with a `chat_state` table in an app-owned SQLite file using the `node:sqlite` module the app already uses, or a single JSON file if you would rather keep app state out of SQLite. A delete becomes one `DELETE ... WHERE chat_id = ?`. Global settings stay in `settings.json`, so the "configuration is set in the web GUI" rule in `DESIGN.md` is unchanged.

### 3. Cache the chat list

- `chatList()` (`server.ts` 773) pages through every conversation with `scanConversations` in a harness transaction, then refreshes the working tracker, on each of its 14 calls (open, new, fork, delete, rename, folder moves and more).

What to change: keep an in-memory index of conversation records, filled once at startup and updated on create, fork, delete and title change. `chatList()` then reads the index, and the tracker refresh runs only when the set of ids changes.

### 4. One watch per chat for all tabs

- Each socket opens its own `conv.watch` (`server.ts` 1180). Two tabs on the same chat run two watches and build every view twice. A per-chat socket map (`chatSockets`, line 1060) already exists for broadcasts.

What to change: one shared watch per open chat with a subscriber count, built on `chatSockets`. The view is built once and sent to every socket on that chat. This pairs well with item 1, since the change list is also built once.

### 5. Typed requests and replies

- 77 handler branches reply with a bare `error`, and 4 actions use their own result types. Replies are untyped, so a renamed field is only found in a browser.

What to change: `shared/protocol.ts` with both directions, an optional `requestId` on every request, and one `result` reply that carries it. The browser resolves a promise per request, so a panel can show its own error and the status line only shows connection state. This also removes the red-dot bug from the UI report.

### 6. App-side module boundaries

- Handlers in `server.ts` read and write 48 module-level constants and variables (stores, maps, timers, settings). `openHarness` takes callbacks into that state, which is why load order matters (BUG-19).
- Today's tests cover pure helpers well, but no handler can be called without the whole server.

What to change: an `AppContext` built in `bootstrap.ts` holds the stores, harness, clients and broadcast functions. Handlers take `(ctx, socket, msg)`. `openHarness` takes the stores it needs as named options, so it no longer depends on declaration order.

### 7. Measure before and after

- The app logs with `console.log` and has no counters. Without numbers, items 1 to 4 can't be judged or tuned.

What to change: count view messages per chat per second, bytes per view message, server time to build a view, and browser time in `render()`. Log a one-line summary per minute while a chat streams, and show it under a debug setting. Record a baseline on a long chat (about 200 entries) before PR 2.

### Not recommended now

- **A front-end framework or build step.** `DESIGN.md` chose plain JavaScript with no build step, and items 1, 5 and the organization report's store and dispatch get most of the benefit without it.
- **Splitting the app into more services.** The app, runner and egress split is set by the security model, and nothing in the code points to the process split as a cost; the cost is in the live view path.

## Plan

Six PRs. The first records a baseline; each later PR reports the same numbers so the gain is shown, not assumed.

| PR | What changes | Needs | Measure or check |
| --- | --- | --- | --- |
| A. Measurements | Counters for view messages per second, bytes per view, view build time and browser `render()` time; a debug setting that shows them | None | Baseline on a chat of about 200 entries while an answer streams |
| B. Per-chat state store | `ChatStateStore` in memory, backed by a `chat_state` SQLite table; migration from `settings.json` and the JSON files, with a backup first; `forget(chatId)` on delete | A (and organization PR 1, which is the same work) | Disk reads per view drop from 8 to 0; a deleted chat leaves no rows; suite green |
| C. Chat list cache and shared watches | In-memory conversation index; one watch per open chat shared through `chatSockets` | A | Chat list time with 100 chats; build count per update with two tabs open drops from 2 to 1 |
| D. Coalesce and compress | At most one view per 100 to 150 ms per chat; `perMessageDeflate` on | A | Messages per second and bytes on the wire while streaming; typing feel checked by hand |
| E. View patches | Settings fields sent on change only; entry patches with a sequence number and full resync; block cache keyed on id and version | B, C, D and organization PR 3 (protocol) | Bytes per message while streaming no longer grow with chat length; reconnect mid-answer shows the same transcript as a reload |
| F. Typed requests and `AppContext` | `requestId` and `result` replies; handlers take `(ctx, socket, msg)`; `openHarness` takes named options | Organization PRs 2, 3 and 5 | Handler tests that run without a server; each panel shows its own errors |

Order: A first. B and C can follow in either order. D is small and can go out early for a quick win. E is the largest and gains most from the others being in place. F rides along with the organization report's router, protocol and startup PRs rather than being separate work.

One decision is needed before PR B:

- [ ] Store per-chat state in an app-owned SQLite file (recommended: one table, real deletes, no whole-file rewrites) or in one JSON file (simpler to read by hand, but keeps the whole-file rewrite).

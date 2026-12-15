# Pi Durable codebase: consistency and organization review

Dec 15, 2026 · @Ang

## Summary

The code works and is well tested (188 test files), but it is organized as two large hubs and a flat folder of 64 files, and each new feature has added its own way of storing state, sending messages and calling other services. Reviewed at main #410 (commit 7844845), by reading the code only.

The nine kinds of inconsistency, worst first:

1. **One file does most of the work.** `src/server.ts` is 1,992 lines. Its WebSocket handler is one `if / else if` chain of 64 message types, about 700 lines long, and the same 800-character view message is built twice.
2. **Per-chat state lives in 15 separate stores.** Some settings are keys inside `settings.json`, others are their own JSON files, each with its own copy of the save code. Deleting a chat cleans up 5 of them and leaves the other 10.
3. **Message names follow no rule.** `billioncontext`, `keepgoing` and `chatmodel` sit beside `queued-steer-now`, `secrets-list` and `secret-grant`.
4. **Errors have no shape.** 77 replies are a bare `error` with no link to the action that failed, while 4 actions have their own `*-result` replies.
5. **The runner and GitHub are called from many places.** 8 places build their own `fetch` with the runner token, and 4 GitHub files each build their own API base and headers.
6. **Startup is a long script at the top of `server.ts`.** Three migrations and the state loads must run in a set order, which already caused one bug (BUG-19).
7. **`src/` is flat.** Only 3 features have their own folder; names such as `folder-delete.ts` mean different things in `src/` and `runner/`.
8. **The front end has no shared state.** `public/app.js` holds 92 top-level variables and 74 hand-written `socket.send` calls, and none of the browser code is type-checked.
9. **The docs mix product and agent logs.** Agent working logs make up 3,229 of the 4,729 lines in `docs/`, the docs index lists 7 of the 19 other files, and it points to an `AGENTS.md` that isn't in the repo.

The plan is 8 PRs. Each one changes structure only, keeps behaviour the same, and is checked by the existing test suite. The first three (message router, per-chat state store, protocol types) unlock most of the rest.

## Codebase map

About 22,800 lines of TypeScript and JavaScript (tests, CSS and HTML not counted) sit in six top-level folders, and two files hold 6,148 of them.

| Area | Files | Lines | What it does |
| --- | --- | --- | --- |
| `src/server.ts` | 1 | 1,992 | HTTP routes, sign-in, uploads, startup migrations, all 64 WebSocket messages, chat list, schedules |
| `src/*.ts` (flat) | 63 | 8,058 | Everything else on the app side, from settings to GitHub tools |
| `src/billion-context/` | 14 | 2,353 | Context compression extension |
| `src/delegate/` | 5 | 824 | Subagent extension |
| `src/tools/` | 1 | 150 | The remote execution env that sends tool calls to the runner |
| `runner/` | 16 | 2,680 | Sandboxed tool runner: exec, files, uploads, git bundles, browser, MCP |
| `shared/` | 2 | 61 | Confinement rule and branch name used by both app and runner |
| `browser/`, `egress/` | 2 | 124 | Browser profile service and the filtered proxy |
| `public/app.js` | 1 | 4,156 | Browser app: socket, state, transcript, every panel |
| `public/*.js` (views) | 35 | 2,362 | Small view and helper modules split out of `app.js` |
| `tests/` | 188 | 25,424 | Unit tests, run with `node --test` |

The 63 flat files in `src/` fall into these groups, though nothing in the folder layout shows it:

- **Chat state:** `chats`, `chat-activity`, `chat-folder`, `chat-instructions`, `chat-model`, `chat-stats`, `hidden-chats`, `subagent-parents`, `message-threads`, `thinking`, `explicit-stop`, `codemode-narrowed`
- **Folders:** `folder-delete`, `folder-rename`, `folder-pins`, `folder-rules`, `folder-migration`, `workspace-config`, `agents-md`
- **Git and GitHub:** `git-push`, `git-policy`, `github-read`, `github-write`, `github-merge`, `github-close`, `push-approval`, `push-allowlist`
- **Secrets and access:** `auth`, `api-keys`, `credentials`, `secret-store`, `secret-grants`, `portal`, `portal-keys`, `portal-bundle`, `ssh-exec`
- **Agent behaviour:** `harness`, `keep-going`, `keep-going-hook`, `turn-limit`, `steer`, `review`, `ask`, `working`, `working-watch`, `notice`, `prompt`
- **Integrations:** `voice`, `audio-settings`, `openai-api`, `web-search`, `mcp`, `mcp-config`, `browser`, `android`, `rea`
- **Plumbing:** `config`, `settings`, `guard`, `confine`, `schedule`, `uploads`, `phase3-backup`

## Findings

Each finding gives the evidence and the files, so it can be checked against the code.

### 1. `server.ts` does too many jobs

- The WebSocket handler (`src/server.ts` 1218 to 1933) is one `if / else if` chain over 64 message types. Each branch parses its own input, checks its own rules and builds its own reply.
- The view message is built twice with the same 19 fields, at lines 1185 and 1190, on two lines of about 800 characters each. A new field has to be added in both places.
- The file also holds the HTTP routes, login, uploads, the startup migrations (lines 149 to 232), voice chats with their own JSON file (441 to 470), the chat list, schedules and shutdown.
- 15 lines are longer than 200 characters and 4 are longer than 400. The longest is 858.
- The indentation slips at line 1653 (`} else if (msg.type === "keepgoing")` has two extra tabs), a sign that the chain is hard to edit.

### 2. Per-chat state is stored in 15 places

| Kind | Where it lives | Code pattern |
| --- | --- | --- |
| Answer review, thinking, chat model, keep going, billion context, delegates, explicit stop, codemode narrowed | Keys inside `settings.json` | A class per setting that re-reads and re-parses `settings.json` on every call |
| Titles, chat instructions, chat folder, hidden chats, subagent parents, chat activity | Own JSON file each | `loadX` / `saveX` function pair, each with its own temp-file-and-rename code |
| Voice chats | `voice-chats.json`, written from inside `server.ts` | Inline code in `server.ts` |

- The temp-file-and-rename write is copied in 20 files. 7 of them write with mode `600`, the rest with the default mode, and some add a final newline while others do not.
- Deleting a chat (`server.ts` 1362) and `pruneChatMapsFor` (1089) clean up the chat folder, explicit stop, codemode narrowed, activity and subagent parent entries. The other 10 stores keep the deleted chat's entries, so `settings.json` grows with every chat ever made.
- `settings.json` mixes global settings, the git remote and 8 per-chat maps, and `settings.ts` itself says it holds "the per-chat review settings" only.

### 3. Message names and shapes follow no rule

- Names: `billioncontext`, `keepgoing`, `chatmodel`, `delegates` and `thinking` have no separator; most others use kebab case (`queued-steer-now`, `workspace-agents-save`).
- Singular and plural mix within one feature: `secrets-list`, `secrets-set` but `secret-grant`; `api-keys-get` but `api-key-create`.
- Verbs mix: `-get` / `-save`, `-list` / `-add` / `-remove`, and bare nouns (`schedules`, `list`, `settings`).
- The `ClientMessage` type (`server.ts` 63) lists `build`, which is a message the server sends to the browser, not one it receives.
- Server replies have no type at all: `send()` takes any object, so the 70 message types `app.js` reads are checked by nothing.

### 4. Errors and results have no common shape

- 77 branches reply `{ type: "error", message }`. The reply does not say which request failed, so the browser shows it in the status line (the cause of the red connection dots in the UI report).
- 4 actions have their own result type (`answer-result`, `push-result`, `delegate-cancel-result`, and `api-key-error` beside `api-key-created`), each with a different shape.

### 5. Calls to other services are rebuilt each time

- The runner is called with a hand-built `fetch` and `Bearer` header in 8 places: 5 in `server.ts` (startup adopt, upload, stage, folder delete, folder rename), plus `git-push.ts`, `mcp.ts` and `browser.ts`. `RemoteExecutionEnv` is a ninth path, and `server.ts` builds a new one in 4 functions.
- The startup adopt call reads the runner token itself (`server.ts` 175), separately from `openHarness`, which reads it again.
- `github-read.ts`, `github-write.ts`, `github-merge.ts` and `github-close.ts` each build `https://api.github.com/repos/...` and their own headers. `harness.ts` 153 to 156 passes the same three options to all four.

### 6. Startup order is held together by comments

- The top of `server.ts` runs three migrations (folderless chats, push allowances, legacy reviews inside `review.ts`), a runner call with retries, and more than 10 state loads, in an order that comments say must not change because `openHarness` can run tools before it returns (BUG-19, "TDZ otherwise").
- `openHarness` takes five positional arguments, four of them callbacks into `server.ts` state, and returns an object with 22 fields.
- One-off migration code (`phase3-backup.ts`, `folder-migration.ts`, `portalStore.importLegacy`) stays in the normal startup path with no record of which migrations have run.

### 7. Folder layout and names

- `src/` has 64 files at the top level and only three feature folders (`billion-context`, `delegate`, `tools`). `tools/` holds one file.
- The same file name means different things on each side: `src/folder-delete.ts` plans a delete, `runner/folder-delete.ts` does it. The same goes for `folder-rename`, `guard`, `browser`, `mcp` and `confine` (where `src/confine.ts` is only a one-line re-export).
- Extension factories are named three ways: `createCodingTools()`, `reviewExtension(...)`, and the plain constant `askExtension`. `github-write.ts` exports `githubOpenExtension`.
- "Folder" and "workspace" name the same thing: `workspace-config.ts` holds per-folder settings and `folder-rules.ts` writes `workspace-instructions.json`.
- Comments point to work items that only the agent logs explain: 27 such tags in `server.ts` and 51 in `app.js` (`BUG-19`, `Card 4E`, `QN1`, `D10`).

### 8. The front end has no shared structure

- `public/app.js` has 92 top-level `let` variables, 135 top-level functions and 242 `getElementById` calls.
- It sends 74 messages with hand-written `{ type: "..." }` objects and reads replies in one long `if` chain from line 1805.
- 35 modules were split out, but their names follow no rule: `*-view.js` for some, plain names (`chat-order.js`, `last-chat.js`, `block-cache.js`) for others.
- `server.ts` 556 keeps a hand-written list of all 43 public files; a new file is not served until someone adds it there.
- `tsconfig.json` covers only `src` and `shared`, so none of the browser code is type-checked.

### 9. Docs and repo hygiene

- `docs/NOTES.md` (1,951 lines), `PLAN.md` (905), `STATE.md` (308) and `NOTES-agent_b.md` (65) are agent working logs and make up 3,229 of the 4,729 lines in `docs/`.
- `docs/README.md` lists 7 of the 19 other files in `docs/`. Missing are `UPGRADING.md`, `PRODUCTION.md`, `WORKFLOW.md`, `DOCKHAND.md`, `AUTO-UPDATE.md`, `IDEAS.md`, the three bug files and the `bugs/`, `templates/` and `redesign/` folders.
- Bugs are tracked four ways: `BUGS.md`, two dated `BUGS-*.md` files and `docs/bugs/`.
- `DESIGN.md` and `BILLION-CONTEXT-PORT.md` cite `AGENTS.md`, which is not in the repo.
- `STATE.md` entries are dated 2026-12-16, a day after this review, so the agents' clocks or notes are off by a day.
- The repo has no formatter or linter config, so style is held only by habit.

## Suggested changes

The aim is that a new feature touches one folder and one message handler, not `server.ts`, `app.js` and a new JSON file.

1. **A message router.** Replace the `if / else if` chain with a table from message type to handler. Each feature folder exports its handlers, for example `folders/handlers.ts` with `folder-delete`, `folder-rename`, `folder-pin`. A handler gets one context object (the socket's send, the active chat, the stores) instead of reaching into `server.ts` variables. The view message is built by one `viewPayload(conv, value)` function.
2. **One per-chat state store.** One `ChatStateStore` holds every per-chat setting in memory, loads once at startup, writes through one atomic-write helper, and has one `forget(chatId)` that clears all 15 kinds. Global settings stay in `settings.json`; per-chat maps move out to `chat-state.json` (or a table in an app-owned SQLite file; see the architecture report). One `writeJsonAtomic(path, data, { mode })` replaces the 20 copies, always with mode `600` and a final newline.
3. **A typed protocol in `shared/protocol.ts`.** Both directions are typed there, with one naming rule: `area.verb` in kebab case (`chat.delete`, `folder.rename`, `secrets.set`, `keep-going.set`). Every request carries an optional `requestId`, and every reply to a request is `{ type: "result", requestId, ok, error? }` or the normal update message. The browser code uses the same file through JSDoc `@typedef` imports, so `checkJs` can check it.
4. **Service clients.** `RunnerClient` (one place for the URL, token, timeouts and the `{ ok, status, error }` shape) and `GithubClient` (one place for the repo, token and headers). The GitHub tools become thin wrappers over it.
5. **Startup in stages.** `bootstrap.ts` runs four named stages: config and secrets, migrations, state stores, harness and server. Migrations move to `src/migrations/NNN-name.ts`, each run once and recorded in `DATA_DIR/migrations.json`. `openHarness` takes one options object with named callbacks.
6. **Feature folders.** Group `src/` by the groups in the codebase map. Name files by role on each side: `src/folders/delete-plan.ts` and `runner/folders/delete.ts`. Drop `src/confine.ts` and import `shared/confine.ts` directly. Use one name for extension factories: `xExtension(options)`. Pick "folder" in code and UI, and keep "workspace" only for the `/workspace` volume.
7. **Front-end store and dispatch.** One `state.js` module owns the 92 variables, `api.js` wraps `socket.send` with typed helpers, and incoming messages go through a dispatch table like the server's. The public file list is built from the `public/` folder at startup, with the same allowlist check for names.
8. **Docs split and tooling.** Move agent logs to `docs/agents/` (`NOTES`, `PLAN`, `STATE`, per-agent notes) and bug files to `docs/bugs/`. Make `docs/README.md` list every file. Add `AGENTS.md`, or remove the references to it. Add a formatter config that matches today's style (tabs, double quotes) and a CI check, so style holds without review.

The target layout:

```
src/
  bootstrap.ts          startup stages
  http/                 routes, login, uploads, static files
  ws/                   socket setup, router, view payload
  chats/                state store, titles, instructions, activity, stats, handlers
  folders/              folder config, rules, pins, delete and rename plans, handlers
  git/                  push, policy, approval, allowlist, GitHub client and tools
  secrets/              secret store, grants, credentials, API keys, portal, ssh
  agent/                harness, keep going, turn limit, steer, review, ask, working
  integrations/         voice, OpenAI API, web search, MCP, browser, android, rea
  extensions/           billion-context/, delegate/, codemode
  migrations/           001-folderless-chats.ts, 002-push-allow.ts, ...
  lib/                  config, json-file, runner client, guard
shared/
  protocol.ts           every WebSocket message, both directions
  confine.ts, git-branch.ts
runner/
  server.ts + folders/, files/, exec/, browser/, mcp/
public/
  app.js (wiring only), state.js, api.js, views/*.js
docs/
  README.md, DESIGN.md, UPGRADING.md, PRODUCTION.md, ...
  agents/  bugs/  redesign/  templates/
```

## Implementation plan

Eight PRs, each a pure move or rename with no change in behaviour, so the full test suite is the check for every one. Run them one at a time, because PRs 1, 2 and 6 all touch `server.ts` and would conflict if run side by side.

| PR | What changes | Needs | Check before merge |
| --- | --- | --- | --- |
| 1. JSON file helper and chat state store | Add `lib/json-file.ts`; move the 15 per-chat stores behind `ChatStateStore` with `forget(chatId)`; a migration moves the 8 maps out of `settings.json` | None | Suite green; a test that `forget` clears all 15 kinds; start the app on a copy of real `DATA_DIR` and compare settings before and after |
| 2. Message router | Table of handlers in `ws/router.ts`; branches move out of `server.ts` one feature at a time; one `viewPayload()` | PR 1 | Suite green; a test that every `ClientMessage` type has exactly one handler |
| 3. Typed protocol | `shared/protocol.ts` with both directions, `requestId`, one `result` reply; old names kept as aliases for one release so open tabs keep working | PR 2 | `tsc` with `checkJs` on `public/` for the files that import it; old and new names both tested |
| 4. Service clients | `RunnerClient` and `GithubClient`; the 8 runner call sites and 4 GitHub tools use them | None | Suite green; the live checks in `scripts/live-*.mjs` for upload, git push and GitHub tools |
| 5. Startup stages and migrations | `bootstrap.ts`, `migrations/` with a run record; `openHarness(options)` | PRs 1 and 4 | Start on an empty `DATA_DIR` and on a copy of a real one; both reach `/healthz` and list the same chats |
| 6. Feature folders | Move files into the target layout, rename the twin files, drop `src/confine.ts`, one extension naming rule | PRs 2 and 5 | Suite green; `git diff -M` shows moves only |
| 7. Front-end store and dispatch | `state.js`, `api.js`, dispatch table, `views/` folder, public list built at startup | PR 3 | Suite green; manual pass over each panel in a browser, since this review could not run one |
| 8. Docs and tooling | `docs/agents/`, `docs/bugs/`, full docs index, `AGENTS.md`, formatter config and CI check | None | CI green; every link in `docs/README.md` opens |

Two decisions are needed before PR 1 and PR 3:

- [ ] Should per-chat state go to a JSON file or to a table in an app-owned SQLite file? The architecture report recommends SQLite.
- [ ] Should old message names keep working for one release, or switch over at once? An at-once switch is simpler but breaks tabs that are open during the update.

Agent instructions should also say that new per-chat settings go through `ChatStateStore` and new messages through the router, so the layout does not drift back.

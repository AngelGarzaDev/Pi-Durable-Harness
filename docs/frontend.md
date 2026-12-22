# Frontend map and organization laws (tracked)

For anyone — human or agent — working in `public/`. This file is the tracked
map; `AGENTS.md` at the repo root is local/gitignored and must not be the only
copy of this knowledge. Laws here win over habit. If code and this file
disagree, stop and check git history/`docs/agents/NOTES.md` before "fixing"
either side.

Scope: vanilla HTML/CSS/JS, no framework, no bundler, no build step for the
frontend. Organization work is mechanical only — same DOM ids, same CSS
cascade outcome, same messages — unless a PLAN item explicitly says otherwise.

## File map

| File | Role |
|---|---|
| `public/index.html` | The shell. Every id the JS touches lives here (245 ids at FO audit). Renaming an id is a contract change (see DOM law). |
| `public/app.js` | Wiring / render / dispatch hub (~4,200 lines). Imports at the top, then sections in order: build + socket init + toast, chat panel/drawer/folder menu, transcript extraction/notice, working/stats/header chip+ring, dock cards, transcript render, sidebar (`renderChats`), WebSocket dispatch (`HANDLERS`, `handleMessage`), composer/focus/Esc, voice, uploads/attach, per-chat + global settings, then a schedules/git/audio/SSH/secrets/MCP tail. MCP form: an optional API key becomes `Authorization: Bearer <key>` for a URL target or `env.API_KEY` for a program, a blank key keeps the saved credential, and the field is never pre-filled; Test connection (`mcp.test`) connects ephemerally, lists tools, and persists nothing. Find code by function name, not line number — lines drift with every tranche. |
| `public/state.js` | DOM refs + constants + the mutable `appState` container (103 fields at FO audit). Imported bindings cannot be reassigned, so shared mutable state lives on `appState` — plus a second channel of imported mutable Sets (`answered`, `decided`, `openTools`, …) mutated directly by `app.js`. DOM refs are grabbed at import (module scripts are deferred, so the DOM exists). |
| `public/api.js` | Transport/request plumbing (WebSocket URL + requester helpers). Read it before changing send/request behaviour; sends are guarded on socket readiness (`docs/bugs/sendmsg-unguarded-ws-send.md`, fixed). |
| `public/views/*-view.js` | Presentation logic per feature (header, sidebar, working, voice, markdown, …). Purity classes below. |
| `public/*.js` helpers (top level) | Non-view helpers: `block-cache.js`, `storage-parse.js`, `scroll-follow.js`, `code-selection.js`, `chat-width.js`, `last-chat.js`, `folder-pins.js`, `chat-order.js`, `view-patch.js`, `ws-url.js`, `ws-request.js`, `agents-count.js`. |
| `public/app.css` | The single stylesheet (~660 lines). Cascade order is load-bearing (see CSS laws). |
| `public/login.html` + `public/login.js` | Standalone pre-auth sign-in. Must stay standalone: `app.css` is not an open path and 401s before auth (`src/server.ts` OPEN_PATHS). Palette is synced to `app.css :root` by hand (comment in the file). |
| `tests/` | See `tests/README.md`. No browser/rendered-DOM layer exists. |

## Views: purity classes (the law for new code)

Verified by importing each file in fresh Node at FO audit:

- **P — pure.** No DOM/globals at import; callable in Node tests. Most views.
- **D — injected-DOM drivers.** No globals at import, but take DOM/elements
  as arguments and mutate what they are given (`confirm-view`, `toast-view`,
  `block-cache`'s `reconcileChildren`). Testable with hand-rolled fakes.
  Label these honestly ("fake-element", "pure-ish") — `block-cache.js`
  claiming "Pure" while mutating its container was an FO finding.
- **X — browser-global.** Touches `document`/`window`/`localStorage`/
  `navigator` at import or call. `state.js`, `api.js`, `login.js` by design.
  `markdown-view.js` is the one impure *view*: top-level DOMPurify hook and
  `enhanceCode` uses `document`/`navigator`; sole caller is `app.js`
  transcript render. Documented exception — do not copy it.

Law: a new view is Node-importable pure (P), or it is labelled D with the DOM
injected. No top-level `document`/`localStorage`/`window` in a new P view.
No view/helper imports `app.js` or `state.js` (no cycles — keep it that way).

## CSS laws

1. **Tokens first.** Colours, font sizes and radii live in `:root` as custom
   properties (`--fs-*`, `--r-*`, …). No new literals outside `:root` except
   with a `/* literal: */` marker (existing pinned exceptions only). Spacing:
   only `--sp-4` remains — the rest of the `--sp` scale was unused and was
   removed in FO T3.
2. **Cascade order is semantics.** At equal specificity the later rule wins.
   Every override (`@media (hover: none)`, `@media (prefers-reduced-motion:
   reduce)`, the `max-width: 760px` phone blocks) must come *after* the base
   rule it overrides. Presence-only test pins cannot see this — it shipped
   twice: the mobile code-Copy reveal (PR #495 reviewer HIGH) and the
   reduced-motion rules, 4 of 6 of which lost to later bases until FO T1.
   Working spinners are exempt from the reduced-motion stop since SPIN1
   (2026-12-19, owner bug report — the spin is the progress signal; the
   attention/focus pulses still stop), so no cascade pair pins them.
   Guard: curated `[override, base]` indexOf-order pairs in
   `tests/css-tokens.test.ts` ("cascade order: …"). Adding an override?
   Add its pair there (or in the owning UI test, phone-ui style).
3. **Specificity traps are real.** `#top .ghost` (id+class) beats a lone
   `#id` rule; the phone sheet restates it as `#top #chatsbtn`. Do not assume
   "id wins" — check specificity, then order.
4. **Exactly two 760px blocks.** `@media (max-width: 760px)` appears twice in
   `app.css`, pinned by `css-tokens` (count == 2): block #1 settings-only, in
   place; block #2 the phone shell at end of file. Do not add a third — put
   the rule in the block that owns the surface. JS side: `phoneMq` in
   `state.js` is the single source for the breakpoint.
5. **[hidden] has one mechanism.** The global `[hidden] { display: none
   !important; }` is the only hidden rule. Narrower `#foo[hidden] {
   display: none; }` rules were redundant and were removed in FO T3 — do not
   re-add them.
6. **Hover-reveal law.** Any control that is `opacity: 0` until hover needs a
   `@media (hover: none)` (touch) reveal plus focus-visible reveal, placed
   *after* the base rule, with an order pin. Nothing hover-only may be
   invisible on a phone.

## JS laws

- **DOM/id contract.** `state.js` grabs ~140 refs at import; `app.js` grabs a
  disjoint inline set. All targets exist in `index.html`. Renaming an id
  without updating both files (and the string pins in tests) halts module
  evaluation half-wired — many `getElementById(...).onclick =` sites are
  unguarded. Dynamic elements are created by class, never by id. Before any
  rename/count change: grep the literal across `public/` *and* `tests/`
  (same fact is often pinned in several files — see `tests/README.md`).
- **Init order / TDZ.** Module-eval consts `toastView`, `confirmAction`,
  `HANDLERS`, `handleMessage`, `send` are used by code that runs at import;
  safety today rests on async callbacks/hoisting and on early consts (the
  `wsFolder`/picker block near the top of `app.js`) sitting *above* the first
  synchronous `renderChats` via `applyRail`. Immediate calls are scattered
  (`applyRail`, `armGestureResumeListeners()`, `schedKindRows()`, …). Do not
  move init calls or consts without the full suite green and a careful
  review. Gathering the init sequence into one place was considered and
  deferred in FO (TDZ risk) — document, don't improvise.
- **Guarded storage only.** Read `localStorage` through `tryLocalGet`
  (`storage-parse.js`), never direct `localStorage.getItem` — especially at
  import. An unguarded read at import once blanked the whole app
  (`docs/bugs/browser-storage-parse-blank-app.md`). `state.js`
  `readSavedLastChat` goes through `tryLocalGet` since FO T2.
- **Folder labels: scoped regex ownership.** `isUnfiledFolder` in
  `views/header-view.js` owns the `chat-<digits>` rule for the app.js/header path (sidebar rows keep their own deliberate copies in `sidebar-view.js` — differing edges below).
  `folderLabelText`: non-string/empty → `null`, `chat-<digits>` → `"Unfiled"`,
  else passthrough. `sidebarFolderLabel` in `sidebar-view.js` deliberately
  differs (falsy → `"Unfiled"`) for sidebar grouping — do not unify without
  checking both callers' tests. A real folder literally named `Unfiled` is
  NOT an unfiled folder; that is why `app.js` folder-note code tests
  `isUnfiledFolder(...)`, not `folderLabelText(...) == "Unfiled"` (FO T2).
- **Settings nav trap.** The settings nav loop assigns `.onclick` to every
  `[data-section]` button; `#logout` sits in the same nav — see the warning
  comment above the loop in `app.js`. Overwriting it breaks Sign out.
- **`handleMessage` precedence is load-bearing.** The result/error gauntlet
  at the top (retired TTS generation, STT/TTS pending/late, audio-saving)
  runs before generic handling in a deliberate order. Do not reorder.
- **Render with `textContent`.** Programmatic rendering (`createElement` +
  `textContent`) is the norm; `innerHTML` is rare and markdown goes through
  the sanitising `markdown-view`. Keep it that way.

## Known-deferred organization risks (FO2 — own items, not drive-by refactors)

Recorded so nobody "helpfully" starts them mid-task: gathering `app.js` init
calls into one sequence; grouping `appState`'s ~103 fields into sub-objects;
extracting `renderChats` (~345 lines), the settings tail, or the voice
mega-block (~880 lines) into views; moving `markdown-view` `enhanceCode`
into `app.js`; unexporting internal-only exports; merging the
`button`/`.btn`/`#new`/`#top .ghost` duplication; relocating the split
folder-row CSS cluster; a shared fake-DOM test factory. Each needs its own
PLAN item with its own pins.

## Tests

`tests/README.md` owns the test index and layer rules. This file owns
organization laws only — keep it that way to avoid drift.

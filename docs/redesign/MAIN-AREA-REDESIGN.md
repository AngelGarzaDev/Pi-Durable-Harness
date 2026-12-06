# Main area redesign: plan for the implementer

Status: design finished and proven on a trial run (2026-12-05). Not applied to the app yet.
Written against `main` at `d2428e4`. Scope: everything to the right of the chat list (`<div id="main">`).
The sidebar, the Settings dialog body and all server behaviour stay as they are.

Read this file to the end before you start. Then follow section 4 in order. Do not redesign anything;
every design decision is already made and the finished CSS, HTML and JavaScript are in this folder.

## 1. What is wrong today

See `shots/before.png` and `shots/before-empty.png`.

1. The header mixes five things: title, a "Pushes without asking" checkbox, Settings, the status text and Sign out.
2. Two bars ("Chat instructions", "Chat options") sit above every chat, and they are wider than the chat.
3. Tool calls and results are tall yellow, green and red blocks of raw JSON. They bury the answers.
4. The composer shows four equal buttons (Attach, Steer, Abort, Send) even when nothing is running, and a second row of buttons under it.
5. "you:" prefixes, a "branch from here" pill inside every bubble, and three different column widths.
6. Bug: once the page connects, `status.textContent = "connected"` deletes the Sign out button that sits inside `#status`.

## 2. The new design

See `shots/after-idle.png`, `shots/after-busy.png`, `shots/after-options.png`, `shots/after-real-app.png`.
Open `docs/redesign/mockup.html` in a browser to try it (add `#busy`, `#notice`, `#options` or `#empty` to the address).

| Area | New behaviour |
|---|---|
| Header | One slim bar: chat title, a status dot with text, then two quiet buttons: **Chat options** and **Settings**. |
| Chat options | A popover under its button. Holds every per-chat switch, "Pushes without asking" (moved from the header) and the chat instructions (moved from its own bar). Closes on a click outside or Escape. It is still `<details id="chatsettings">`, so it works without JavaScript and the existing tests stay valid. |
| Sign out | Moves into the Settings dialog, next to Close. This fixes bug 6. |
| Status | Green dot = connected, grey = connecting or disconnected, red = anything else. |
| Column | One width (`--col: 48rem`) for transcript, notice, working line, questions and composer. |
| Your messages | Right-aligned bubble, no "you:" prefix. |
| Answers | Plain text on the page background, no bubble. |
| Tool steps | One quiet line each: coloured dot, name, first line of the content. Click to open the full text. Errors stay red. |
| Branch | "Branch from here" is a small text button under a message, shown on hover or keyboard focus. |
| Composer | One rounded box: text on top; below it "+" (attach), Mic (when voice is on), and a round Send button. **Steer** and **Stop** appear only while a run is in progress. |
| Under the composer | The Enter hint, and Compact / New context as small text buttons. |
| Empty chat | Centred line "What are we working on?". |

Known trade-off (accepted): on touch screens, an entry that ends in a tool row has no Branch button. Entries that end in text keep it.

## 3. Files in this folder

| File | What it is |
|---|---|
| `main-area.css` | The finished CSS, in four parts marked `/* @@section A..D */`. |
| `top.html` | The finished header markup (`#top`, with the Chat options popover). |
| `bottom.html` | The finished markup from `#transcript` to the end of `#main`. |
| `build.mjs` | Puts the three files above into `public/index.html` (`--apply`), or builds `mockup.html` (no argument). |
| `mock.js` | Sample data for the mockup. It also holds the real `renderToolRow` and `render` functions, marked `// COPY`. |
| `apply-code.py` | Makes the JavaScript and server edits and copies the new files into place. |
| `files/status-view.js` | New module for `public/`. |
| `files/status-view.test.ts`, `files/main-area.test.ts` | New tests for `tests/`. |
| `shots/` | Before and after screenshots. |

## 4. Steps

Work from the repo root. `/tmp` on this host cannot run programs, so tests need `TMPDIR=/var/tmp`.

1. Start clean and on a new branch.
   ```
   git status --short          # must print nothing
   git fetch origin && git checkout -b agent/main-area-redesign origin/main
   git checkout <branch that holds docs/redesign> -- docs/redesign     # only if the folder is not there
   TMPDIR=/var/tmp npm test    # note the number of passing tests
   ```
2. Apply the HTML and CSS.
   ```
   node docs/redesign/build.mjs --apply
   ```
   Expected last line: `wrote public/index.html`. If it throws `anchor not found`, see section 6.
3. Apply the code.
   ```
   python3 docs/redesign/apply-code.py
   ```
   Expected: three `edited` lines and three `copied` lines. If it stops with `expected exactly one match`, nothing was written; do that edit by hand from section 5 and then do the remaining edits by hand too.
4. Check.
   ```
   node --check public/app.js
   npm run typecheck
   TMPDIR=/var/tmp npm test
   ```
   Expected: the earlier count plus 12 tests, 0 failing (the trial run gave 657 pass). Do not edit or delete an existing test to get there. If an existing test fails, the markup moved away from what section 7 lists; fix the markup.
5. Look at it in a browser. Deploy dev (`docker compose up -d --build`, then `curl -s http://127.0.0.1:8787/healthz` must print `ok`; re-attach the dev test network as docs/STATE.md says). Then go through the checklist in section 8.
6. Document: add a short entry to `docs/NOTES.md` (what changed, the trade-off in section 2), tick the item in `docs/PLAN.md`, rewrite the redesign lines in `docs/STATE.md`.
7. Commit, push the branch and open the pull request as `docs/WORKFLOW.md` says. Do not delete `docs/redesign/`.

Steps 2 and 3 can each run only once. To start again: `git checkout public src && rm -f public/status-view.js tests/main-area.test.ts tests/status-view.test.ts`.

## 5. What `apply-code.py` changes (do these by hand only if the script stops)

All in `public/app.js` unless another file is named.

1. Imports. Replace `import { collapsePlan, expandLabel } from "./tool-view.js";` with `import { toolSummary } from "./tool-view.js";`. After the `working-view.js` import add `import { statusState } from "./status-view.js";`.
2. Status. Directly after `const status = document.getElementById("status");` add:
   ```js
   // The header status: text plus a coloured dot (data-state is read by the CSS).
   function setStatus(text) {
   	status.textContent = text;
   	status.dataset.state = statusState(text);
   }
   ```
   Then change every other `status.textContent = X;` in the file to `setStatus(X);` (there were 7). Afterwards `grep -c "status.textContent = " public/app.js` must print `1`.
3. Busy flag. In `showWorking`, after the line `el.hidden = !text;` add `document.body.classList.toggle("busy", !!text);`.
4. Transcript. Delete everything from the comment line that starts `// A long tool-call or tool-result block shows a preview and a button` up to, but not including, the comment line that starts `// Folders the person has collapsed in the sidebar` (that is `renderToolBlock` and `render`). Put in its place the two functions from `docs/redesign/mock.js`, from the line `// COPY (public/app.js): one tool call` up to, but not including, `// ---- stand-in data below`. Copy them unchanged.
5. Popover. Directly before `document.getElementById("compact").onclick` add:
   ```js
   // Chat options popover: a <details> in the header. A click outside it, or Escape, closes it.
   const chatSettings = document.getElementById("chatsettings");
   document.addEventListener("click", (e) => { if (chatSettings.open && !e.target.closest("#chatsettings")) chatSettings.open = false; });
   document.addEventListener("keydown", (e) => { if (e.key === "Escape" && chatSettings.open) chatSettings.open = false; });
   ```
6. `public/tool-view.js`: add at the end (keep `collapsePlan` and `expandLabel`; their tests stay):
   ```js
   /** The one-line text shown on a closed tool row: the first non-empty line, trimmed and cut to max characters. */
   export function toolSummary(text, max = 160) {
   	const line = String(text ?? "").split("\n").map((l) => l.trim()).find((l) => l) ?? "";
   	return line.length > max ? line.slice(0, max) + "…" : line;
   }
   ```
7. `src/server.ts`: in the `PUBLIC_FILES` set, add `"status-view.js"` after `"working-view.js"`. Without this the page stays on "connecting…" for ever, because the browser cannot load the module. Restart the server after this change.
8. Copy `docs/redesign/files/status-view.js` to `public/`, and the two `*.test.ts` files to `tests/`.

## 6. If `build.mjs --apply` says "anchor not found"

`public/index.html` changed after this plan was written. The script finds each region by its first and last line:

| Region | Starts at the line that begins | Ends before the line that begins |
|---|---|---|
| CSS A | `/* main column */` | `/* The update bar must obey` |
| CSS B | `#instr, #chatsettings {` | `.keyrow {` |
| CSS C | `/* notices and questions */` | the next `@media (max-width: 760px) {` |
| CSS D | the last `@media (max-width: 760px) {` | `</style>` |
| Header | `<div id="top">` | `<dialog id="globaldlg"` |
| Bottom | `<details id="instr">` | `<script type="module" src="chat-width.js">` |

Find what the missing line looks like now, correct that one string in `build.mjs`, and run it again. Before you do, compare the old region with `top.html` / `bottom.html`: if someone added a new control (a new `id`) to the old markup, add it to the matching file first, or `tests/settings-gui.test.ts` will fail. The script also moves Sign out: it replaces `<button type="button" id="globalclose">Close</button>` with a `<span class="settings-head-actions">` that holds `#logout` and `#globalclose`.

## 7. Rules the markup must keep (existing tests read `public/index.html` as text)

- Every `id` that `public/app.js` looks up must exist exactly once. Do not rename or drop any `id`.
- `#attach`, `#steer`, `#stop`, `#send` and `<textarea id="msg"` are inside `<form id="f">`, before its first `</form>`.
- The seven option ids (`readaloud`, `review`, `reviewer`, `thinkingchat`, `billioncontext`, `keepgoing`, `keepmax`) are between the exact text `<details id="chatsettings">` and the first `</details>`. Keep that opening tag free of other attributes.
- `#compact` and `#reset` are between `<div id="actions">` and its first `</div>`, so `#actions` holds no nested `<div>` before them.
- The text `Shift+Enter for a new line` stays in the page.
- `#working` comes after `#transcript` and before `#questions`.
- `<div id="updatebar"` keeps `hidden` and has no inline `style`; the CSS keeps `[hidden] { display: none !important }` and a `#updatebar {` rule with `display: flex`.
- `#msg`, `#f` and `#instrtext` keep `autocomplete="off"`.
- The page security policy allows inline `<svg>` but no `data:` images and no inline scripts. Icons are inline SVG.
- `app.js` sets the text of `#mic` to "Mic" / "Stop", so Mic stays a text button, not an icon.

## 8. Browser checklist (step 5)

- [ ] No errors in the browser console; the status shows a green dot and "connected".
- [ ] Header shows only the title, status, Chat options and Settings. No bars above the chat.
- [ ] Chat options opens under its button; every switch still works and survives a reload; Escape and a click outside close it.
- [ ] Chat instructions save from the popover ("Saved" appears).
- [ ] Settings dialog has Sign out next to Close, and it signs out.
- [ ] Send a message that makes the model use a tool (dev: `claude-haiku-5-5`, context limit 100000 or less; record the live test in docs/NOTES.md). While it runs: "Working…" line, Steer and Stop visible. After it ends: both gone.
- [ ] Tool steps are one line each; a click opens the full text; an open row stays open when the next update arrives.
- [ ] Hovering a message shows "Branch from here", and it still creates a branch.
- [ ] A turn-limit or error notice appears just above the composer, in the same column.
- [ ] At 400 px width: header fits on one line, composer and popover stay inside the screen.

## 9. Not part of this work

- The sidebar and the inside of the Settings, Workspace, Browser, About and MCP dialogs.
- Old unused CSS rules (`#mcp`, `#settings`, `.keyrow`). Leave them.
- A light theme, React, or any new dependency.

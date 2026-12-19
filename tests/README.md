# Frontend test map

Which file to extend, and how the layers work. Organization laws live in
`docs/frontend.md`; this file owns only the test index.

## Run

```sh
node --import tsx --test tests/<file>.test.ts   # one file
npm run typecheck                                # types/JSDoc gate
npm test                                         # full suite (compare against the baseline in docs/agents/STATE.md; CI is authoritative)
```

## First move, always: grep the literal

The same fact is often pinned in several files, and files are named after
features, not after the strings they pin. Before renaming, recounting or
restyling anything user-visible, grep the exact literal across `tests/` and
update every pin at the same strength — or deliberately flip the pin with a
dated comment saying why (precedents: phone-ui 44px exceptions, FO T3
hidden/tag flips). Lessons paid for: NOTES 1784 (comment shipped instead of
pins) and 2070 (full suite caught duplicate-literal pins a brief missed).

## Layers (filename does **not** tell you the layer)

- **Pure-helper unit** — imports a view/helper in Node and calls it
  (`header-view`, `sidebar-view`, `storage-parse`, `working-view` pure
  parts, …). Fast, no DOM. New view logic goes here first.
- **String-pin UI** — reads `public/*` as text and asserts substrings/regex,
  counts, and indexOf order (`phone-ui`, `css-tokens`, `css-parts`,
  `chat-panel`, `chats-settings`, `sidebar-ui`, `working-detail-ui`,
  `a11y-ui`, `main-area`, `settings-dialog-hidden`, `update-bar`, …).
  Brittle by design: exact substrings break on cosmetic edits, and presence
  pins are blind to cascade order — pair every new override with an order
  assertion (see `docs/frontend.md` CSS laws).
- **Fake-DOM driver** — hand-rolled fake elements/dialogs/timers in Node, no
  browser, no jsdom (`confirm-view`, `toast-view`, `block-cache`,
  `code-selection`). Per-file fakes today; a shared factory is deferred (FO2).

There is **no rendered-DOM/browser layer**. A green string-pin proves the
source text, not the rendered result — `docs/bugs/qn-background-
notifications-open.md` is the cautionary tale (targeted green, live feature
broken in an unexercised runtime gate).

## Feature → primary test file(s)

| Area | Extend |
|---|---|
| Phone ≤760px, 44px targets, chats drawer, hover:none reveals, iOS-zoom font sizes | `phone-ui.test.ts` (primary owner of drawer facts) |
| CSS tokens, exactly-two-760px, cascade-order guard pairs | `css-tokens.test.ts` |
| CSS selector/part pins | `css-parts.test.ts` |
| Chat panel drawer, options groups, push-allow removal | `chat-panel.test.ts` |
| Global settings dialog, nav headings, Sign out pin, unlock bar | `chats-settings.test.ts`; hidden-attribute behaviour: `settings-dialog-hidden.test.ts`, `update-bar.test.ts` |
| Working spinner/labels, reduced motion | `working-view.test.ts` (pure) + cascade pairs in `css-tokens.test.ts`; detail width: `working-detail-ui.test.ts` |
| Header chip/ring, folder label (`folderLabelText`, `isUnfiledFolder`) | `header-view.test.ts`; aria-label pins: `a11y-ui.test.ts`; shell structure: `main-area.test.ts` |
| Sidebar grouping/labels (pure) and app.js/index pins | `sidebar-view.test.ts`; `sidebar-ui.test.ts` (note: also pins drawer CSS — grep both before touching drawer CSS) |
| Composer/dock/transcript strings | `composer.test.ts`, `dock-ui.test.ts` / `dock-view.test.ts` |
| Storage parsing/guards | `storage-parse.test.ts` |
| Injected-DOM drivers | `confirm-view.test.ts`, `toast-view.test.ts`, `block-cache.test.ts`, `code-selection.test.ts` |

This table covers the frontend surface only; server/`src` tests follow their
own feature names. When in doubt, the grep-the-literal rule above finds the
owner faster than this table.

## Shared helpers

`tests/helpers/` — import style is with the `.ts` extension
(`from "./helpers/free-port.ts"`). `ui-source.ts` (FO T5) provides the shared
public-source readers (`readPublic`, brace-counted media-block slicing,
comment-stripping rule lists, first/last 760px block accessors) used by
`phone-ui`, `css-tokens`, `sidebar-ui`, `chats-settings` and
`working-detail-ui`. Prefer it over new per-file `readFileSync`/slice
reinventions; preserve first-vs-last block semantics explicitly (they
differ per file). `working-view.test.ts` still reads sources per-test —
known churn, deliberately not migrated (FO2).

# Bug: Unguarded localStorage reads at startup can blank the app permanently

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH4; extended by lead read of app.js)
- **Severity:** medium — corrupt/blocked storage throws during module import, blank page on every load until site data is manually cleared
- **Area:** browser startup (`public/state.js`, `public/app.js`)

## Symptom

Several startup reads of `localStorage` are unguarded. Worst is in the `appState` literal evaluated at module import: `new Set(JSON.parse(localStorage.getItem(collapsedKey) ?? "[]"))`. Corrupt/truncated JSON throws `SyntaxError`; valid non-array JSON throws (`new Set(123)`) or silently becomes a Set of characters (`new Set("abc")`); and `getItem` itself throws `SecurityError` where storage is blocked. Any of these kills module evaluation → blank page on every reload. The same unguarded-`getItem` shape exists at `app.js:1176` (chat width, module eval) and `app.js:2489` (`pdw.notify`, module eval). Contrast the guarded `readSavedLastChat` in the same file (`state.js:9-11`) and the guarded unread-dot parse (`app.js:1246-1249`).

## Evidence

- `public/state.js:227-228` (collapsed/expanded folder sets, import-time, no try/catch, no array shape check).
- `public/app.js:1176` and `:1191`: `parseChatWidth(localStorage.getItem(CHAT_WIDTH_KEY))` — the parser validates the value, not the `getItem` call.
- `public/app.js:2489`: `localStorage.getItem("pdw.notify")` unguarded at module eval.
- Normal writers (`app.js:1542,1753,1945,2151-2152`) emit valid arrays, so corruption must come from outside (manual edit, older build, disk) or storage being blocked — hence medium, not high.
- No test references `pdw-collapsed-folders`; the equivalent `last-chat.js` path is guarded and tested.

## Cause / open suspects

Startup code grew unguarded reads beside guarded ones; the folder-set parse never got the shape check the unread-dot parse has.

## Verification plan

Pure-helper unit tests (new `public/storage-parse.js`): corrupt JSON, non-array JSON, and mixed-type arrays all yield a safe empty/filtered Set; `getItem` throwing yields null. Fix: parse via the guarded helper in `state.js`; route the app.js width/notify reads through the guarded getter.

## Resolution

Fixed on `agent/a-bug-hunt-2026-12-17`: new pure `public/storage-parse.js` (`tryLocalGet` never throws; `parseStringSet` accepts only JSON arrays of strings, else empty Set). Wired into `state.js` (collapsed/expanded) and `app.js` (chat width, unread, pdw.debug, pdw.notify import-time reads). Tests in `tests/storage-parse.test.ts` (helper unit tests + source pins). Typecheck passes.

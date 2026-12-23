# CONV-HIDE — hide work, subagents and history folded in conversation mode

Owner 2026-12-23: "Let's hide work, subagents, and history folder while in conversation mode." Corrected: "*history folded, not folder."

## Depends on
Nothing. Builds on the existing Show filter (WA-7): #transcript.show-conversation already hides .kind-work (except failed runs), .kind-thinking, .kind-note, .kind-event at public/app.css:754, and Problems mode already hides .kind-fold there (:755).

## Needs
- Exact DOM classes: work = .kind-work (run rows app.js:1161, single tool rows); subagents = .kind-subagent (gutter rows, delivered reports, details.tool.kind-subagent); history folded = .kind-fold on the .fold-row band (app.js:1444).
- Decision (lead): keep the .run-has-error exception — failed runs stay visible in conversation mode, as in Problems mode, so failures are not silently concealed (rationale pinned in tests/align-fix.test.ts:46). One-selector change to hide them too if the owner asks.

## Build
- public/app.css: extend the :754 show-conversation :is(...) list with .kind-subagent and .kind-fold. CSS-only; no JS/markup/protocol change. Everything/problems/live-entry rules untouched.
- tests/show-filter.test.ts: update the :84 pin to the new selector list.

## Acceptance
- Targeted suites pass (show-filter, conversation-mode, live-view, align-fix, event-view, main-area, run-view, messages-ui).
- Full npm test = exact 22-fail container baseline, none conv-hide-related.
- Owner visual check after redeploy: conversation mode shows no subagent rows and no folded-history bands; failed runs still visible.

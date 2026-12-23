**Card TURN-FIX — only your own messages start a turn.** [ ] Depends: nothing (WORKAREA #592 and background-report collapse #597 merged). Owner request 2026-12-23: spec check of today's GUI changes, "create a card to correct".

Problem: WA-2 numbers turns by counting every `pi.user` entry that yields a `cls: "user"` item (`public/app.js` 1262-1284, test at 1271). Since PR #597, a delivered background subagent report is still a `pi.user` entry with a `cls: "user"` item (`items()` 342-343, `kind: "subagent"`, identified by `delegateReportInfo` in `public/views/delegate-view.js` 73-99). So each delivered report:
- gets its own "TURN N" divider, which splits the turn it belongs to in two;
- moves every later turn number up by one, so the numbers no longer match the requests you sent;
- becomes the pinned turn bar's text ("[Background subagent …]") while you scroll past it;
- adds a blue turn tick to the jump rail (1200).
Steered messages (kind `steer`, tagged since WA-FIX #595) start a new turn the same way, though they are part of the run already going.

Owns: the turn-assignment block in `render()` (`public/app.js` 1262-1284) and `public/views/turn-view.js` if a helper moves there; tests in `tests/turn-view.test.ts`.

Build: a user item starts a turn only when its kind is `you` or `spoken`. Items of kind `subagent` (delivered reports) and `steer` join the current turn: their tool items count toward its steps and files, and they get no divider, no number and no rail tick. Put the rule in one exported helper (`startsTurn(item)` in `turn-view.js`) so the numbering, the divider, the pinned bar and the rail all use it. If no turn has started yet in the loaded window (the window opens on a report or a steer), attach it to an unnumbered turn as today's `hasEarlier` case does.

Acceptance: a transcript fixture of request, report, request numbers TURN 1 and TURN 2, with one divider each and the report inside turn 1; a steer inside a run adds no divider; the pinned bar never shows report text; jump-rail turn ticks equal the number of your own requests; existing `turn-view`, `kind-tags`, `delegate-view`, `show-filter`, `messages-ui` suites green; full gate vs the 22 known container fails; independent reviewer; pinned CI.

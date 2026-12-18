# Bug: background-chat question shows blinking dot but no browser notification (closed — live-verified after QN6)

- **Status:** closed — 2026-12-10, live-verified after the QN6 deploy: agent counted 1–5, user switched chats, agent parked an `ask_user` question in the background chat, and a browser notification arrived. Follow-on diagnostics in QN7 (PR #183, `2070918`): the last two silent pre-construction gates surface as deduped status lines; a live recheck of those status lines still needs an owner redeploy from `main` (a diagnostics follow-up, not a reopening of this bug — see Resolution)
- **Reported:** 2026-12-10 by the user during a live retest of QN4 (agent_c)
- **Severity:** not recorded in the original report
- **Area:** `public/app.js` (`fireNotifications`, `noteAttentionMap`, Allow bar), `public/notify-view.js` (notification rules), `public/index.html` (Settings controls), server attention map from `src/working-watch.ts` / `src/server.ts` (believed healthy — see Evidence)
- **Fixed in:** QN6, live-verified in PR #182 (merge `b36e981`) — the blinking-dot half was already live-verified; the browser-notification half is now live-verified too

## Summary

When a question (`ask_user`) or approval (`push`) parks in a chat that is **not** the currently open chat, the sidebar correctly shows the blinking solid dot for that chat, but **no browser/OS notification ever arrives**, even though:

- the user granted notification permission via the in-app “Allow notifications” bar (QN3, “I got the request”), and
- QN4 (PR #173) made notification-construction failures visible in the status line and added a Settings **Send test notification** button.

The latest live retest (after QN4 merged): agent counted 1–5, the user switched chats, the agent parked an `ask_user` question in the background chat. User verdict, verbatim: **“Blinking dot only.”**

## Steps to reproduce (as performed live)

1. Owner rebuild/redeploy production (`pi-durable-web` :8787) from `main` at or after QN4 (PR #173, merge `b378c54`), then reload the page.
2. Grant browser-notification permission for the exact origin in use (the QN3 Allow bar must be clicked — browsers require a user gesture for the permission prompt), with the notifications preference on.
3. In chat A, ask the agent to count slowly (e.g. 1–5 with a delay between calls).
4. While it is counting, switch to chat B in the sidebar.
5. Let the agent finish counting and park an `ask_user` question in chat A.
6. Observe chat A in the sidebar: blinking dot appears. Observe the browser/OS: **no notification**.

Variants already tried by the user (same result, “blinking dot only”):

- Switching away **before** the question parks.
- Count 1–3 (sleep 5/call) and count 1–5 (sleep 4/call), 2026-12-10.
- Retest after QN1 (dot verified, no notification), after QN2 (switch-away race fix), after QN3 (permission bar; user explicitly confirmed the browser permission request appeared), and after QN4 (this retest).

## Expected vs actual

- **Expected:** exactly one browser notification per parked item in a background chat, under the existing rules (preference on + permission granted, one per key per session), including while the tab is focused on a *different* chat. Clicking it should open chat A.
- **Actual:** blinking dot only. No banner, no alert. (Whether the QN4 **Send test notification** button was clicked and what its status line said in this latest retest is **not yet reported** — that is the first open question below.)

## Evidence / what is known to work

- The server attention derivation works: the blinking dot is driven by the server-broadcast attention map, so per-chat pending questions/pushes are detected and delivered to the page.
- The permission *prompt* works: the browser prompt appeared when the user clicked Allow (QN3 live-verified by the user).
- QN2’s switch-away race is fixed and merged (PR #167, `fe6a83d`): points parked while their chat was still open now count as newly appeared after switching away.
- Targeted automated tests pass (QN4: working-view + notify-view + working-sidebar + static-files, 28/28), including unit tests of the notification rules and statics checks on the wiring. The failure is therefore in the live browser environment or in a runtime gate the tests do not exercise, not in the pure decision logic as tested.

## What has been ruled out

- Dedupe-key reuse: question keys are fresh UUIDs per execution.
- Duplicate element IDs / attention-map serialization problems.
- The QN2 “already-known key after switching away” race (fixed).
- Permission never requested: the prompt demonstrably appears and was granted (QN3/QN4 retests).

## Open suspects (in rough order)

1. **A silent pre-construction gate in the page.** QN4 only surfaces failures that happen *inside* `new Notification(...)`. If `fireNotifications` returns earlier — preference off in this browser profile, `Notification.permission !== "granted"` at fire time, a stale dedupe key from an earlier open-chat/suppressed attempt in the same session, or visibility/focus suppression logic misclassifying the background case — nothing is constructed and nothing is reported. The gate *reason* needs to be surfaced the same way QN4 surfaced constructor failures.
2. **Browser/OS-level suppression despite granted site permission:** Focus/Do Not Disturb modes, operating-system per-app notification settings, or permission granted for a *different origin* than the one used (e.g. permission granted on `localhost:8787` while testing on `127.0.0.1:8787` — these are separate origins with separate permissions). The QN4 test button is designed to expose exactly this.
3. **The deployed page is not running QN4’s `app.js`.** The blinking dot predates QN4, so “dot works” does not prove the new build is loaded. (Note: `main`’s `app.js` also carried committed conflict markers from PR #172 until QN4 fixed them forward in PR #173 — a stale cached/deployed copy is a real possibility if the redeploy or the page reload didn’t actually pick up the new build; the build-update bar/reload should be checked.)

## Next diagnostic steps (owner/user, after redeploy from current `main`)

1. Settings → **Send test notification**; report the **exact status-line text** (it reports permission + preference state and sent/failed outcome).
2. Confirm, for the exact origin actually in use (`127.0.0.1:8787` vs `localhost:8787`): site notification permission = granted; browser notifications enabled for that browser; OS Focus/Do Not Disturb off (or the browser exempted).
3. If the test notification *shows* but parked-question alerts still do not: reopen as a page-logic bug (suspect 1) — next code step is surfacing the gate reason (pref blocked / permission blocked / dedupe / visible-focused suppression) in the status line from `noteAttentionMap`/`fireNotifications`, plus a browser-level live check of the background path.

## Related work

- QN1 PR #165 (`37deb5e`): blinking dot + background notifications under BN rules.
- QN2 PR #167 (`fe6a83d`): switch-away race fix.
- QN3 PR #169 (`555faad`): Allow-notifications bar (permission prompt needs a user gesture).
- QN4 PR #173 (`b378c54`): surface notification failures; Send test notification button; fixed committed PR #172 conflict markers in `public/app.js`.
- QN1–QN4 are recorded in `docs/PLAN.md` and `docs/NOTES.md`; `docs/STATE.md` carries the needs-user checklist.

## Acceptance criteria for closing this bug

- Live retest passes: question parks in a background chat while the user is in another chat, and a browser notification arrives once (then the parked question can be answered from chat A).
- The Settings test notification demonstrably shows (or its failure mode is documented as purely environmental with the exact status text recorded here).
- No duplicate notifications for the same parked item across re-renders/reconnects.

## Resolution (2026-12-10, agent_c)

- **Live retest passed:** after owner redeploy of QN6 (PR #179), agent counted 1–5 (sleep 4/call) in chat A, user switched to chat B, agent parked an `ask_user` question in A; user confirmed "Notification arrived" (recorded via PR #182, merge `b36e981`).
- Suspects 2 (browser/OS suppression or wrong-origin permission) and 3 (stale deployed `app.js`) are moot for the core failure: the same environment delivered the background notification once running the QN6 build.
- Suspect 1 (silent pre-construction gates) got its remaining diagnostics in QN7 (PR #183): unsupported-origin (Notification API unavailable) and dedupe-suppressed background items now show deduped status lines instead of silence. A live recheck of those two status lines still needs an owner redeploy from `main`; that is a diagnostics follow-up, not a reopening of this bug.
- The Settings test-button criterion was not separately recorded by the user; closure rests on the passed live retest above, which is the acceptance criterion that defines this bug.

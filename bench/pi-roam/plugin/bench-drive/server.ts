// BENCH-DRIVE SKETCH (PI-ROAM-BENCH, agent_a) — NOT YET BUILT OR RUN.
// Contract names/shapes VERIFIED 2026-12-24 against the pinned tree
// (583bd4056f717d8fb42f518c91e432e72e9d5aff) apps/roam/plugins/sessions/
// contract.ts (~lines 690-800):
//   SessionControl = sessionsPlugin.remote("control", { version: 1,
//     params: { session: SessionId }, hostAddress: Session({session}),
//     methods: { send(ServerInput), answer({conversation?, entries? 1..100}),
//                stop({conversation?}) } })
//   ServerInput = { conversation?, text (min 1), author (InputAuthor,
//     required), entry?: { kind (1..200), data }, requestId (required,
//     1..200, idempotent — same requestId sends once), whenBusy?:
//     "steer" | "followUp" }
//   answer() -> ControlAnswer { state: "working" | "idle", answers:
//     [{ text, at (EpochMs), author: InputAuthor | null }] } oldest-first;
//     ANSWER_ENTRIES_MAX = 100.
//   stop({conversation?}) -> { stopped: boolean }
// docs/sessions.md: SessionControl is served on a session's worker for
// the server alone; agent-to-agent plugin ({kind:"agent",session,name})
// is the agent-facing path. InputAuthor variants must still be read from
// the pinned contract at build time (person | agent | subagent report |
// agent of session | plugin code per docs).
//
// Bench harness use (server-side bench code, not an agent):
//   const control = host.root.get(SessionControl, { session: workerId });
//   await control.send({
//     text: taskSliceText,
//     author: { kind: "agent", session: driverSessionId, name: "bench-driver" },
//     requestId: "bench:" + runId + ":" + sliceId,
//   });
//   // completion: poll answer() until state === "idle" with answers;
//   // the answers[] texts (oldest-first) are the worker's replies and
//   // wall-clock ends at the idle transition. Timeout path:
//   await control.stop({}); // { stopped } — abort the slice run
//
// LIMITS (honest): (1) this file is a sketch, not a compiled plugin —
// exact import specifier for SessionControl from the pinned contract and
// the InputAuthor variant shapes are to be pinned when the plugin is
// built under apps/roam plugins layout; (2) a scripted faux-model smoke
// via testServer/testHarness (/v1/testing) should run before any
// live-model pilot; (3) no run has been driven through this sketch yet.
export const benchDriveSketch = "see header";

// Reviewer M5 note (apply when this sketch is built): completion must
// snapshot a cursor from answer() BEFORE send, witness a working state
// after send, then require idle AND a new answer past the cursor.
// answers are oldest-first and capped at ANSWER_ENTRIES_MAX (100), so
// compare by the at timestamp and count, never by position alone.

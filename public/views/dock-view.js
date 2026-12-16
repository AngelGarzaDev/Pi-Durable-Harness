// Needs-you dock header (Phase 3). Pure helpers, so tests can load this file without a browser.
//
// The waiting count is questions + pushes only: a parked ask_user question or a github_push approval
// needs the user, whereas queued messages are already on their way (they join after the current step)
// and get an uncounted subhead in the dock instead. Odd shapes never throw: a missing or non-array
// list counts as 0, so a malformed view shows no waiting header rather than a guessed number.

/** Number of items waiting for the user: questions + pushes in `state` ({ questions, pushes }); queued is excluded. */
export function waitingCount(state) {
	if (!state || typeof state !== "object") return 0;
	const questions = Array.isArray(state.questions) ? state.questions.length : 0;
	const pushes = Array.isArray(state.pushes) ? state.pushes.length : 0;
	return questions + pushes;
}

/** Dock heading for a waiting count ("Waiting for you · N"), or null when nothing is waiting or the count is invalid. */
export function dockHeaderText(count) {
	if (!Number.isInteger(count) || count <= 0) return null;
	return `Waiting for you · ${count}`;
}

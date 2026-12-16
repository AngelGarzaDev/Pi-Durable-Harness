// Approval card for github_push. Pure functions, so tests can load this file without a browser.

// The WebSocket message that decides a push. Returns null when the push has no id to decide.
// allowAlways only counts with an approval: a rejection never saves a standing permission.
export function pushDecisionMessage(push, approve, allowAlways = false) {
	if (!push || typeof push.taskId !== "number" || typeof push.key !== "string") return null;
	const ok = approve === true;
	return { type: "push.decide", taskId: push.taskId, key: push.key, approve: ok, allowAlways: ok && allowAlways === true };
}

// The three choices on a push card. "Push and turn on Pushes without asking" is listed second and says what
// it covers: it turns on the folder setting, so every chat in this folder inherits it.
/** @type {ReadonlyArray<readonly [string, boolean, boolean]>} */
export const PUSH_CHOICES = [
	["Push", true, false],
	["Push and turn on Pushes without asking", true, true],
	["Decline", false, false],
];

// Heading line: what is pushed, how many commits, and how many files, with the cut-off noted. A push bundled from a
// remote SSH checkout names its source ("<host>:<path>") so the card shows where the commits come from.
// A nested local push (directory inside the chat folder) names its /workspace/<folder>/<directory> path.
export function pushSummaryLine(push) {
	const commits = push.commitCount === 1 ? "1 commit" : `${push.commitCount} commits`;
	const total = push.filesTotal ?? (push.files ?? []).length;
	const files = total === 1 ? "1 file" : `${total} files`;
	const shown = (push.files ?? []).length;
	const cut = total > shown ? ` (first ${shown} shown)` : "";
	const from = push.source ? ` from ${push.source}` : (typeof push.directory === "string" && push.directory && typeof push.folder === "string" && push.folder ? ` from /workspace/${push.folder}/${push.directory}` : "");
	return `Push ${push.branch ?? "main"} to origin${from}: ${commits}, ${files}${cut}.`;
}

// One line per commit: short sha, author, subject.
export function commitLine(commit) {
	return `${String(commit.sha ?? "").slice(0, 8)}  ${commit.author ?? ""}: ${commit.subject ?? ""}`;
}

// One line per file: git status letter and path.
export function fileLine(file) {
	return `${file.status}  ${file.path}`;
}

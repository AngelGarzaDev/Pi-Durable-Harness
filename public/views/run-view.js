// Run summary lines for a sequence of tool steps. Pure functions, so tests can load this file without a browser.

// The tally a tool name counts toward in a run summary.
export function classifyTool(name) {
	if (name === "read") return "read";
	if (name === "write" || name === "edit") return "edited";
	if (name === "bash") return "command";
	if (name === "delegate") return "subagent";
	return "other";
}

// The file or command a tool call acts on, for a one-line step label.
export function targetOf(args) {
	if (!args || typeof args !== "object") return "";
	for (const key of ["path", "filePath", "file", "filename"]) {
		if (typeof args[key] === "string") return args[key];
	}
	if (typeof args.command === "string") return args.command.split("\n")[0];
	return "";
}

// Lines of a text block: split on "\n", with a trailing newline not creating an extra line.
function textLines(text) {
	if (text === "") return [];
	const lines = text.split("\n");
	if (text.endsWith("\n")) lines.pop();
	return lines;
}

// First string value among keys on obj, or undefined.
function firstString(obj, keys) {
	for (const key of keys) {
		if (typeof obj?.[key] === "string") return obj[key];
	}
	return undefined;
}

// Multiset line difference between an edit's old and new text: a line such as "b" appearing
// twice in the old text and once in the new text counts as one removal, not a set difference.
function editDiff(oldText, newText) {
	const counts = new Map();
	for (const line of textLines(oldText)) counts.set(line, (counts.get(line) ?? 0) - 1);
	for (const line of textLines(newText)) counts.set(line, (counts.get(line) ?? 0) + 1);
	let added = 0;
	let removed = 0;
	for (const delta of counts.values()) {
		if (delta > 0) added += delta;
		else removed -= delta;
	}
	return { added, removed };
}

// Added and removed line counts for an edit or write call, or null for any other tool or shape.
// Edit fields are oldText/newText (the edit tool sends them in an edits array; a flat
// oldText/newText pair and the old_string/new_string spellings are accepted too).
// A write counts every line of its content as added.
export function diffCounts(tool, args) {
	if (!args || typeof args !== "object") return null;
	if (tool === "write") {
		if (typeof args.content !== "string") return null;
		return { added: textLines(args.content).length, removed: 0 };
	}
	if (tool !== "edit") return null;
	const pairs = [];
	if (Array.isArray(args.edits)) {
		for (const edit of args.edits) {
			if (!edit || typeof edit !== "object") continue;
			const oldText = firstString(edit, ["oldText", "old_string"]);
			const newText = firstString(edit, ["newText", "new_string"]);
			if (oldText !== undefined && newText !== undefined) pairs.push([oldText, newText]);
		}
	}
	if (pairs.length === 0) {
		const oldText = firstString(args, ["oldText", "old_string"]);
		const newText = firstString(args, ["newText", "new_string"]);
		if (oldText !== undefined && newText !== undefined) pairs.push([oldText, newText]);
	}
	if (pairs.length === 0) return null;
	let added = 0;
	let removed = 0;
	for (const [oldText, newText] of pairs) {
		const diff = editDiff(oldText, newText);
		added += diff.added;
		removed += diff.removed;
	}
	return { added, removed };
}

// The last n lines of a text block, joined with "\n". Non-string or empty text gives "".
export function tailLines(text, n = 5) {
	if (typeof text !== "string" || text === "") return "";
	const count = Math.trunc(n);
	if (!(count > 0)) return "";
	return textLines(text).slice(-count).join("\n");
}

// Pairs tool calls with their results FIFO: each result takes the oldest unpaired preceding
// call, a result with no waiting call stands alone, and unpaired trailing calls keep result null.
export function pairSteps(items) {
	if (!Array.isArray(items)) return [];
	const steps = [];
	const waiting = [];
	for (const item of items) {
		if (!item || typeof item !== "object") continue;
		if (item.cls === "tool-call") {
			const step = { call: item, result: null, ok: true, tool: item.tool ?? "" };
			steps.push(step);
			waiting.push(step);
		} else if (item.cls === "tool-result" || item.cls === "tool-error") {
			const ok = item.cls !== "tool-error" && item.ok !== false;
			const step = waiting.shift();
			if (step) {
				step.result = item;
				step.ok = ok;
				step.tool = step.call?.tool ?? item.tool ?? "";
			} else {
				steps.push({ call: null, result: item, ok, tool: item.tool ?? "" });
			}
		}
	}
	return steps;
}

// Totals for a run: step and error counts, tallies by tool kind, and duration summed from the
// calls (deduped by msgKey when present, so a call listed twice is only counted once).
export function summarizeRun(steps) {
	const list = Array.isArray(steps) ? steps : [];
	const tallies = { read: 0, edited: 0, command: 0, subagent: 0, other: 0 };
	let errors = 0;
	let durationMs = 0;
	const seen = new Set();
	for (const step of list) {
		if (!step?.ok) errors += 1;
		tallies[classifyTool(step?.tool)] += 1;
		const call = step?.call;
		if (!call || typeof call !== "object") continue;
		const key = call.msgKey;
		if (key !== undefined && key !== null) {
			if (seen.has(key)) continue;
			seen.add(key);
		}
		const duration = call.durationMs;
		if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) durationMs += duration;
	}
	return { steps: list.length, errors, tallies, durationMs };
}

// A duration in short form: "45s", "1m 12s" (both parts always) or "1h 5m".
export function formatDuration(ms) {
	const value = typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : 0;
	const totalSeconds = Math.round(value / 1000);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	if (totalSeconds < 3600) return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
	return `${Math.floor(totalSeconds / 3600)}h ${Math.floor((totalSeconds % 3600) / 60)}m`;
}

// One-line summary of a run, or "" when it has no steps. The duration segment is
// omitted when the run duration is unknown (not > 0).
export function formatRunSummary(summary) {
	const steps = summary?.steps ?? 0;
	if (!(steps > 0)) return "";
	const parts = [];
	const durationMs = summary?.durationMs;
	if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0) parts.push(`Worked for ${formatDuration(durationMs)}`);
	parts.push(`${steps} step${steps === 1 ? "" : "s"}`);
	const tallies = summary?.tallies ?? {};
	const bits = [];
	if (tallies.read > 0) bits.push(`read ${tallies.read} file${tallies.read === 1 ? "" : "s"}`);
	if (tallies.edited > 0) bits.push(`edited ${tallies.edited}`);
	if (tallies.command > 0) bits.push(`ran ${tallies.command} command${tallies.command === 1 ? "" : "s"}`);
	if (tallies.subagent > 0) bits.push(`ran ${tallies.subagent} subagent${tallies.subagent === 1 ? "" : "s"}`);
	if (tallies.other > 0) bits.push(`${tallies.other} other tool${tallies.other === 1 ? "" : "s"}`);
	if (bits.length > 0) parts.push(bits.join(", "));
	return parts.join(" · ");
}

// WA-4 run head: monospace "Work · N steps · read A · edited B · commands C · subagent D"
// with the duration split out for the right side of the summary line. Empty label at 0 steps.
export function formatWorkSummary(summary) {
	const steps = summary?.steps ?? 0;
	if (!(steps > 0)) return { label: "", duration: "" };
	const tallies = summary?.tallies ?? {};
	const bits = [];
	if (tallies.read > 0) bits.push(`read ${tallies.read}`);
	if (tallies.edited > 0) bits.push(`edited ${tallies.edited}`);
	if (tallies.command > 0) bits.push(`commands ${tallies.command}`);
	if (tallies.subagent > 0) bits.push(`subagent ${tallies.subagent}`);
	if (tallies.other > 0) bits.push(`other ${tallies.other}`);
	const durationMs = summary?.durationMs;
	return {
		label: ["Work", `${steps} step${steps === 1 ? "" : "s"}`, ...bits].join(" · "),
		duration: typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0 ? formatDuration(durationMs) : "",
	};
}

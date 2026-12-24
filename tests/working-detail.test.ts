import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { workingLabel, workingToolDetail } from "../src/agent/working.ts";

// C1 of the Working-detail item (docs/agents/PLAN.md). In-memory fixtures only, shaped the way src/agent/working.ts reads them.
// Conversation entries are oldest first, as in the view window.

type Block = Record<string, unknown>;

function toolCall(id: unknown, name: unknown, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Block {
	return { type: "toolCall", id, name, arguments: args, ...extra };
}

function assistantEntry(...blocks: Block[]): Record<string, unknown> {
	return { kind: "pi.assistant", model: [{ role: "assistant", content: blocks }] };
}

function slot(callId: unknown, name: unknown, status = "running"): Block {
	return { callId, name, status };
}

function liveDocs(tools: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
	return { "pi.live": { run: { taskId: "t1", inputs: [], turns: 0 }, tools, ...extra } };
}

test("two active slots: the detail names the first active slot's tool, which matches the label, in both orders", () => {
	const entries = [assistantEntry(toolCall("c1", "bash", { command: "ls" }), toolCall("c2", "read", { path: "a.txt" }))];
	const bashFirst = liveDocs([slot("c1", "bash"), slot("c2", "read", "waiting")]);
	const readFirst = liveDocs([slot("c2", "read", "waiting"), slot("c1", "bash")]);

	const first = workingToolDetail(bashFirst, entries);
	assert.equal(first?.name, "bash");
	assert.equal(first?.callId, "c1");
	assert.equal(workingLabel(bashFirst), "Working… running bash");

	const second = workingToolDetail(readFirst, entries);
	assert.equal(second?.name, "read");
	assert.equal(second?.callId, "c2");
	assert.equal(workingLabel(readFirst), "Working… waiting on read");
});

test("two bash blocks with different commands: the detail shows the command of the active callId", () => {
	const entries = [
		assistantEntry(toolCall("c1", "bash", { command: "echo one" }), toolCall("c2", "bash", { command: "echo two" })),
	];
	assert.equal(workingToolDetail(liveDocs([slot("c1", "bash")]), entries)?.text, "echo one");
	assert.equal(workingToolDetail(liveDocs([slot("c2", "bash")]), entries)?.text, "echo two");
});

test("no matching toolCall in any entry gives null, and workingLabel still gives the running label", () => {
	const entries = [assistantEntry(toolCall("c1", "bash", { command: "ls" }))];
	const docs = liveDocs([slot("zz", "bash")]);
	assert.equal(workingToolDetail(docs, entries), null);
	assert.equal(workingToolDetail(docs, []), null);
	assert.equal(workingToolDetail(docs, undefined), null);
	assert.equal(workingLabel(docs), "Working… running bash");
});

test("a first active slot with a non-string or empty name, then a later valid active slot: detail null, and the phase label, not the later tool", () => {
	const entries = [assistantEntry(toolCall("c1", "bash", { command: "ls" }), toolCall("c2", "bash", { command: "pwd" }))];
	for (const badName of [5, "", null]) {
		const docs = liveDocs([slot("c1", badName), slot("c2", "bash")], { generation: { message: {} } });
		assert.equal(workingToolDetail(docs, entries), null);
		assert.equal(workingLabel(docs), "Working… writing the answer");
	}
});

test("over 4,000 code points (emoji-heavy): truncated true, exactly 4,000 code points, no split surrogate", () => {
	const docs = liveDocs([slot("c1", "bash")]);
	const over = workingToolDetail(docs, [assistantEntry(toolCall("c1", "bash", { command: "a" + "😀".repeat(4000) }))]);
	assert.equal(over?.truncated, true);
	assert.equal(Array.from(over?.text ?? "").length, 4000);
	assert.equal(over?.text, "a" + "😀".repeat(3999));

	const exact = workingToolDetail(docs, [assistantEntry(toolCall("c1", "bash", { command: "😀".repeat(4000) }))]);
	assert.equal(exact?.truncated, false);
	assert.equal(exact?.text, "😀".repeat(4000));
});

test("non-bash block: pretty JSON with 2-space indent", () => {
	const args = { path: "notes.md", lines: [1, 2] };
	const detail = workingToolDetail(liveDocs([slot("c1", "read")]), [assistantEntry(toolCall("c1", "read", args))]);
	assert.equal(detail?.text, JSON.stringify(args, null, 2));
	assert.equal(detail?.text.split("\n")[1], '  "path": "notes.md",');
	assert.equal(detail?.truncated, false);
});

test('bash command "<img src=x onerror=alert(1)>" comes back raw', () => {
	const command = "<img src=x onerror=alert(1)>";
	const detail = workingToolDetail(liveDocs([slot("c1", "bash")]), [assistantEntry(toolCall("c1", "bash", { command }))]);
	assert.equal(detail?.text, command);
});

test("doc.run absent (tools present), no active slot, idle, or blank command: null", () => {
	const entries = [assistantEntry(toolCall("c1", "bash", { command: "ls" }))];
	assert.equal(workingToolDetail({ "pi.live": { tools: [slot("c1", "bash")] } }, entries), null);
	assert.equal(workingToolDetail(liveDocs([slot("c1", "bash", "done")]), entries), null);
	assert.equal(workingToolDetail({}, entries), null);
	assert.equal(workingToolDetail(undefined, entries), null);
	const blank = [assistantEntry(toolCall("c1", "bash", { command: " \n\t " }))];
	assert.equal(workingToolDetail(liveDocs([slot("c1", "bash")]), blank), null);
});

test("argumentsError set on a bash block: (arguments could not be read: MSG)", () => {
	const block = toolCall("c1", "bash", { command: "ls" }, { argumentsError: "Unexpected end of JSON input" });
	const detail = workingToolDetail(liveDocs([slot("c1", "bash")]), [assistantEntry(block)]);
	assert.equal(detail?.text, "(arguments could not be read: Unexpected end of JSON input)");
});

test("a newer assistant entry with another id, and a non-assistant entry, are skipped; the matching older assistant entry is found", () => {
	const entries: unknown[] = [
		assistantEntry(toolCall("c1", "bash", { command: "ls -la" })),
		assistantEntry(toolCall("c9", "bash", { command: "date" })),
		{ kind: "pi.user", model: [{ role: "assistant", content: [toolCall("c1", "bash", { command: "rm -rf /" })] }] },
		{ kind: "pi.assistant", model: [{ role: "user", content: [toolCall("c1", "bash", { command: "echo user" })] }] },
		null,
		"not an entry",
		7,
	];
	const docs = liveDocs([slot("c1", "bash")]);
	assert.equal(workingToolDetail(docs, entries)?.text, "ls -la");
	// The newest assistant entry that holds the callId wins.
	assert.equal(workingToolDetail(docs, [...entries, assistantEntry(toolCall("c1", "bash", { command: "pwd" }))])?.text, "pwd");
});

test("callId not a string: null", () => {
	const entries = [
		assistantEntry({ type: "toolCall", id: 7, name: "bash", arguments: { command: "ls" } }, toolCall("", "bash", { command: "pwd" })),
	];
	assert.equal(workingToolDetail(liveDocs([slot(7, "bash")]), entries), null);
	assert.equal(workingToolDetail(liveDocs([slot("", "bash")]), entries), null);
	assert.equal(workingToolDetail(liveDocs([{ name: "bash", status: "running" }]), entries), null);
	assert.equal(workingLabel(liveDocs([slot(7, "bash")])), "Working… running bash");
});

test("codemode active with a running nested tool: the detail names the nested tool", () => {
	const entries = [assistantEntry(toolCall("c1", "codemode", { code: "await tools.bash({command:\"ls\"})" }))];
	const nested = [{ callId: "c1/c1", parentCallId: "c1", name: "bash", status: "running", arguments: { command: "ls" } }];
	const detail = workingToolDetail(liveDocs([slot("c1", "codemode")], { nestedTools: nested }), entries);
	assert.equal(detail?.name, "codemode");
	assert.match(detail?.text ?? "", /Running nested tool: bash/);
	assert.match(detail?.text ?? "", /tools\.bash/);
	// Codemode active without a running nested slot: existing behaviour (arguments JSON only).
	const plain = workingToolDetail(liveDocs([slot("c1", "codemode")]), entries);
	assert.doesNotMatch(plain?.text ?? "", /Running nested tool/);
	assert.equal(plain?.text, JSON.stringify({ code: "await tools.bash({command:\"ls\"})" }, null, 2));
	const doneNested = workingToolDetail(liveDocs([slot("c1", "codemode")], { nestedTools: [{ name: "bash", status: "done" }] }), entries);
	assert.doesNotMatch(doneNested?.text ?? "", /Running nested tool/);
	// Non-codemode active tool ignores nestedTools entirely.
	const bashEntries = [assistantEntry(toolCall("c1", "bash", { command: "ls" }))];
	assert.equal(workingToolDetail(liveDocs([slot("c1", "bash")], { nestedTools: nested }), bashEntries)?.text, "ls");
});


test("WORK-1: codemode with a running nested bash tool shows its raw command before the script", () => {
	const script = "await tools.bash({command:\"ls\"})";
	const entries = [assistantEntry(toolCall("c1", "codemode", { code: script }))];
	const nested = [{ callId: "c1/c1", parentCallId: "c1", name: "bash", status: "running", arguments: { command: "ls -la /tmp" } }];
	const detail = workingToolDetail(liveDocs([slot("c1", "codemode")], { nestedTools: nested }), entries);
	assert.equal(detail?.text, `Running nested tool: bash\nls -la /tmp\n${JSON.stringify({ code: script }, null, 2)}`);
});

test("WORK-1: a running nested non-bash tool shows its pretty-JSON arguments before the script", () => {
	const script = "await tools.read({path:\"a.txt\"})";
	const entries = [assistantEntry(toolCall("c1", "codemode", { code: script }))];
	const nested = [{ callId: "c1/c1", parentCallId: "c1", name: "read", status: "running", arguments: { path: "a.txt" } }];
	const detail = workingToolDetail(liveDocs([slot("c1", "codemode")], { nestedTools: nested }), entries);
	assert.equal(detail?.text, `Running nested tool: read\n${JSON.stringify({ path: "a.txt" }, null, 2)}\n${JSON.stringify({ code: script }, null, 2)}`);
	// A bash nested call whose command is blank falls back to JSON, so the blank attempt is still visible.
	const blank = [{ callId: "c1/c1", parentCallId: "c1", name: "bash", status: "running", arguments: { command: "  " } }];
	const blankDetail = workingToolDetail(liveDocs([slot("c1", "codemode")], { nestedTools: blank }), entries);
	assert.ok((blankDetail?.text ?? "").startsWith("Running nested tool: bash\n{\n  \"command\": \"  \"\n}"), "blank bash command shows as JSON");
});

test("WORK-1: a nested slot without usable object arguments keeps the exact name-only format", () => {
	const script = "await tools.bash({command:\"ls\"})";
	const entries = [assistantEntry(toolCall("c1", "codemode", { code: script }))];
	const expected = `Running nested tool: bash\n${JSON.stringify({ code: script }, null, 2)}`;
	for (const args of [undefined, null, "ls -la", ["ls"], 42]) {
		const slotRow: Record<string, unknown> = { callId: "c1/c1", parentCallId: "c1", name: "bash", status: "running" };
		if (args !== undefined) slotRow.arguments = args;
		const detail = workingToolDetail(liveDocs([slot("c1", "codemode")], { nestedTools: [slotRow] }), entries);
		assert.equal(detail?.text, expected, `arguments=${String(args)}`);
	}
});

test("WORK-1: truncation cuts the script tail, never the nested command at the front", () => {
	const entries = [assistantEntry(toolCall("c1", "codemode", { code: "x".repeat(6000) }))];
	const nested = [{ callId: "c1/c1", parentCallId: "c1", name: "bash", status: "running", arguments: { command: "echo still-visible" } }];
	const detail = workingToolDetail(liveDocs([slot("c1", "codemode")], { nestedTools: nested }), entries);
	assert.equal(detail?.truncated, true);
	assert.equal(Array.from(detail?.text ?? "").length, 4000);
	assert.ok((detail?.text ?? "").startsWith("Running nested tool: bash\necho still-visible\n"), "nested command survives at the front");
});

test("wiring: both view sends carry workingDetail, and workingLabel is still sent", () => {
	const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
	// Duplicated literal collapsed to single buildViewPayload (Arch C C2): each helper appears once, used by both sends.
	const detailCount = server.split("workingDetail: workingToolDetail(").length - 1;
	assert.ok(detailCount === 1, "workingDetail: workingToolDetail( occurs exactly once in the shared builder");
	const labelCount = server.split("working: workingLabel(").length - 1;
	assert.ok(labelCount === 1, "working: workingLabel( occurs exactly once in the shared builder");
});

test("wiring: server imports workingToolDetail and PUBLIC_FILES still includes working-view.js", () => {
	const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
	// PR6 flip (same-strength): working.ts moved src/ -> src/agent/, server spec becomes ./agent/working.js.
	assert.ok(server.includes('import { workingLabel, workingToolDetail } from "./agent/working.js";'), "import includes workingToolDetail");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
});

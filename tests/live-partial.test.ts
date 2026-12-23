// LIVE-STREAM LS-1: livePartial projection units + a faux-provider recording test.
// The faux test streams thinking+text chunk-by-chunk through the real harness and records
// what actually lands in pi.live pre-commit (block types, key stability) — the evidence
// LS-2 delta rules rest on; findings are written up in NOTES.md by the lead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxThinking } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { LIVE_PARTIAL_MAX_BYTES, livePartial } from "../src/agent/live-partial.ts";

function docs(live: unknown): Record<string, unknown> {
	return { "pi.live": live };
}
function liveWith(content: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		run: { taskId: 42, inputs: [], turns: 0 },
		generation: { attempt: 1, message: { content, timestamp: 999 } },
		...extra,
	};
}

test("livePartial: null without a run or generation message", () => {
	assert.equal(livePartial(undefined), null);
	assert.equal(livePartial(null), null);
	assert.equal(livePartial({}), null);
	assert.equal(livePartial(docs({})), null);
	assert.equal(livePartial(docs({ run: { taskId: 1 } })), null, "run without generation");
	assert.equal(livePartial(docs({ run: { taskId: 1 }, generation: { attempt: 0 } })), null, "generation without message");
	assert.equal(livePartial(docs({ run: { taskId: 1 }, generation: { attempt: 0, message: { content: "nope" } } })), null, "message without content array");
	assert.equal(livePartial(docs("junk")), null);
});

test("livePartial: projects text/thinking in order, excludes tool calls, never forwards signatures or args", () => {
	const p = livePartial(
		docs(
			liveWith([
				{ type: "thinking", thinking: "hmm", thinkingSignature: "sig-1" },
				{ type: "text", text: "answer", textSignature: "sig-2" },
				{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
				{ type: "text", text: "" },
				{ type: "mystery", text: "ignored" },
			]),
		),
	);
	assert.deepEqual(p, {
		key: "42:1",
		blocks: [
			{ kind: "thinking", text: "hmm" },
			{ kind: "text", text: "answer" },
			{ kind: "text", text: "" },
		],
	});
});

test("livePartial: thinking text fallback and redacted normalisation", () => {
	// Committed-entry rendering reads .thinking ?? .text; the projection mirrors it.
	assert.deepEqual(livePartial(docs(liveWith([{ type: "thinking", text: "legacy-field" }])))?.blocks, [{ kind: "thinking", text: "legacy-field" }]);
	assert.deepEqual(
		livePartial(docs(liveWith([{ type: "thinking", thinking: "[Reasoning redacted]", redacted: true }])))?.blocks,
		[{ kind: "thinking", text: "", redacted: true }],
		"redacted thinking forwards empty text, never the placeholder",
	);
	assert.deepEqual(livePartial(docs(liveWith([{ type: "redacted_thinking", data: "abc" }])))?.blocks, [{ kind: "thinking", text: "", redacted: true }]);
	assert.deepEqual(livePartial(docs(liveWith([{ type: "thinking", thinking: "[Reasoning redacted]" }])))?.blocks, [{ kind: "thinking", text: "", redacted: true }], "placeholder text is suppressed even without the flag");
});

test("livePartial: key is run task + attempt, timestamp fallback, tool-only partial is non-null with no blocks", () => {
	assert.equal(livePartial(docs(liveWith([{ type: "toolCall", id: "c1", name: "bash", arguments: {} }])))?.key, "42:1");
	const noTask = livePartial(docs({ run: {}, generation: { attempt: 2, message: { content: [{ type: "text", text: "x" }], timestamp: 123 } } }));
	assert.equal(noTask?.key, "ts123:2");
	const noAttempt = livePartial(docs({ run: { taskId: "t7" }, generation: { message: { content: [] } } }));
	assert.equal(noAttempt?.key, "t7:0");
	assert.deepEqual(noAttempt?.blocks, [], "a generation message with no content blocks projects to an empty block list, not null");
	const emptyTask = livePartial(docs({ run: { taskId: "" }, generation: { attempt: 2, message: { content: [], timestamp: 123 } } }));
	assert.equal(emptyTask?.key, "ts123:2", "empty-string taskId falls back to timestamp");
	const nanAttempt = livePartial(docs({ run: { taskId: 42 }, generation: { attempt: Number.NaN, message: { content: [] } } }));
	assert.equal(nanAttempt?.key, "42:0", "non-finite attempt defaults to 0");
});

test("livePartial: 64KB cap keeps the tail, preserves block count/order, marks the drop once", () => {
	const big = "a".repeat(40000);
	const p = livePartial(docs(liveWith([{ type: "thinking", thinking: big }, { type: "text", text: big }])));
	assert.ok(p);
	assert.equal(p.blocks.length, 2, "block count preserved under the cap");
	const totalBytes = p.blocks.reduce((s, b) => s + new TextEncoder().encode(b.text).length, 0);
	assert.equal(totalBytes, LIVE_PARTIAL_MAX_BYTES);
	assert.ok(p.blocks[0]!.text.startsWith("…"), "leading ellipsis marks the dropped head");
	assert.ok(p.blocks[0]!.text.endsWith("a") && p.blocks[1]!.text === big, "tail kept intact");
	const single = livePartial(docs(liveWith([{ type: "text", text: "a".repeat(70000) }])));
	assert.equal(new TextEncoder().encode(single!.blocks[0]!.text).length, LIVE_PARTIAL_MAX_BYTES);
	assert.ok(single!.blocks[0]!.text.startsWith("…"));
});

test("livePartial: cap multibyte cuts, exact boundaries, degenerate fields, redacted under cap", () => {
	// Mid-character cut: 100 ASCII bytes then 3-byte euros; the excess cut lands inside a euro.
	const euroTail = "a".repeat(100) + "€".repeat(21845);
	const cappedText = livePartial(docs(liveWith([{ type: "text", text: euroTail }])))?.blocks[0]?.text ?? "";
	assert.ok(new TextEncoder().encode(cappedText).length <= LIVE_PARTIAL_MAX_BYTES, "multibyte cap never overshoots");
	assert.ok(!cappedText.includes(String.fromCharCode(0xfffd)), "no replacement chars from a mid-character cut");
	assert.ok(cappedText.startsWith("…") && cappedText.endsWith("€€"), "ellipsis lead, euro tail kept");
	// Exact boundaries: MAX-3 bytes pass untouched; exactly MAX drops 3 and gains the 3-byte ellipsis.
	const atBudget = "a".repeat(LIVE_PARTIAL_MAX_BYTES - 3);
	assert.equal(livePartial(docs(liveWith([{ type: "text", text: atBudget }])))?.blocks[0]?.text, atBudget, "MAX-3 bytes need no cap");
	const atMax = livePartial(docs(liveWith([{ type: "text", text: "a".repeat(LIVE_PARTIAL_MAX_BYTES) }])))?.blocks[0]?.text ?? "";
	assert.equal(new TextEncoder().encode(atMax).length, LIVE_PARTIAL_MAX_BYTES);
	assert.ok(atMax.startsWith("…") && atMax.endsWith("aaa"), "exactly MAX: 3 dropped, ellipsis added");
	// Non-record entries skipped; non-string fields degrade to empty/fallback.
	assert.deepEqual(livePartial(docs(liveWith([null, "junk", { type: "text", text: "x" }])))?.blocks, [{ kind: "text", text: "x" }]);
	assert.deepEqual(livePartial(docs(liveWith([{ type: "text", text: 42 }, { type: "thinking", thinking: 7, text: "legacy" }, { type: "thinking" }])))?.blocks, [
		{ kind: "text", text: "" },
		{ kind: "thinking", text: "legacy" },
		{ kind: "thinking", text: "" },
	]);
	// Redacted flag survives the cap.
	const redactedCapped = livePartial(docs(liveWith([{ type: "thinking", thinking: "[Reasoning redacted]", redacted: true }, { type: "text", text: "b".repeat(70000) }])));
	assert.deepEqual(redactedCapped?.blocks[0], { kind: "thinking", text: "", redacted: true });
});
test("LS-1 wiring: buildViewPayload attaches live from docs (static pin, server module is private)", () => {
	const root = join(import.meta.dirname, "..");
	const server = readFileSync(join(root, "src", "server.ts"), "utf8");
	assert.match(server, /live: livePartial\(value\.docs\)/, "full views carry the projected live partial");
	assert.match(server, /import \{ livePartial \} from "\.\/agent\/live-partial\.js";/, "server imports the projection");
});

async function waitFor<T>(read: () => T | undefined, ms = 20000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = read();
		if (v !== undefined) return v;
		if (Date.now() > end) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 10));
	}
}

test("LS-1 faux recording: slow thinking+text partials reach pi.live pre-commit under a stable per-run key", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-live-partial-"));
	// tokenSize is in tokens (1 token = 4 chars in the faux streamer): 1-token chunks at
	// 20 tokens/s = 50ms per 4-char chunk, so a ~90-char thinking block streams for ~1s —
	// several 100ms-throttled pi.live commits land before the entry commits.
	const faux = fauxProvider({ tokensPerSecond: 20, tokenSize: { min: 1, max: 1 } });
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	const storage = await openNodeSqliteStorage(join(dir, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.getModel().provider, modelId: faux.getModel().id } } });
	const watch = await root.watch(BACKGROUND_CONTEXT);
	try {
		watch.start(() => {});
		const snapshots: { key: string; kinds: string[]; thinking: string; text: string }[] = [];
		const poll = setInterval(() => {
			const p = livePartial(watch.value.docs as Record<string, unknown>);
			if (!p) return;
			const snap = {
				key: p.key,
				kinds: p.blocks.map((b) => b.kind),
				thinking: p.blocks.filter((b) => b.kind === "thinking").map((b) => b.text).join(""),
				text: p.blocks.filter((b) => b.kind === "text").map((b) => b.text).join(""),
			};
			const last = snapshots.at(-1);
			if (!last || last.key !== snap.key || last.thinking !== snap.thinking || last.text !== snap.text) snapshots.push(snap);
		}, 10);
		try {
			const docs = () => watch.value.docs as Record<string, unknown>;
			const thinking1 = "thinking slowly about the first question and considering every detail carefully";
			const answer1 = "answer one streamed in slowly piece by piece for the recording";
			faux.setResponses([fauxAssistantMessage([fauxThinking(thinking1), fauxText(answer1)])]);
			await root.submit({ type: "input", content: "first slow question", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			await waitFor(() => (JSON.stringify(watch.value.entries).includes(answer1) ? true : undefined));
			await waitFor(() => (livePartial(docs()) === null ? true : undefined));
			const turn1 = snapshots.splice(0);
			assert.ok(turn1.length >= 2, `turn1: multiple distinct pre-commit partials observed (${turn1.length})`);
			assert.ok(turn1.every((s) => s.key === turn1[0]!.key), "turn1: key stable within the generation");
			assert.ok(
				turn1.some((s) => s.thinking.length > 0 && s.thinking.length < thinking1.length),
				"turn1: a partial with growing thinking reached pi.live before commit",
			);
			assert.ok(turn1.some((s) => s.kinds.includes("thinking")) && turn1.some((s) => s.kinds.includes("text")), "turn1: thinking and text block kinds both observed");
			assert.equal(Math.max(...turn1.map((s) => s.thinking.length)), thinking1.length, "turn1: thinking completes in the partial");
			assert.ok(turn1.some((s) => s.text.length > 0 && s.text.length < answer1.length), "turn1: a partial with growing text reached pi.live before commit");
			// Turn 2: a fresh run/generation must not reuse turn 1's key.
			const thinking2 = "thinking about the second question and weighing the options with care";
			const answer2 = "answer two also streamed slowly piece by piece here";
			faux.setResponses([fauxAssistantMessage([fauxThinking(thinking2), fauxText(answer2)])]);
			await root.submit({ type: "input", content: "second slow question", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			await waitFor(() => (JSON.stringify(watch.value.entries).includes(answer2) ? true : undefined));
			await waitFor(() => (livePartial(docs()) === null ? true : undefined));
			const turn2 = snapshots.splice(0);
			assert.ok(turn2.length >= 2, `turn2: multiple distinct pre-commit partials observed (${turn2.length})`);
			assert.ok(turn2.every((s) => s.key === turn2[0]!.key), "turn2: key stable within its generation");
			assert.notEqual(turn2[0]!.key, turn1[0]!.key, "turn2: composite key differs across runs (attempt alone would collide)");
		} finally {
			clearInterval(poll);
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
		rmSync(dir, { recursive: true, force: true });
	}
});

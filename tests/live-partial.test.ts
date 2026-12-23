// LIVE-STREAM LS-1/LS-4: livePartial(docs) projection units, plus a paced faux
// integration run proving partials reach the projection pre-commit (thinking
// grows appended-only within a step, resets at the step boundary, and is null
// after completion), logging snapshot byte sizes for the LS-4 record.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { livePartial } from "../src/agent/live-partial.ts";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";
import { COMPRESS_TOOL_NAME } from "../src/extensions/billion-context/tools.ts";

function docsWith(content: unknown[], run: Record<string, unknown> = { taskId: "t1" }, generation: Record<string, unknown> = {}) {
	return {
		"pi.live": {
			run,
			generation: { attempt: 2, message: { timestamp: 123, content }, ...generation },
		},
	} as Record<string, unknown>;
}

test("livePartial is null without a run or a generation message", () => {
	assert.equal(livePartial(undefined), null);
	assert.equal(livePartial({}), null);
	assert.equal(livePartial({ "pi.live": {} }), null);
	assert.equal(livePartial({ "pi.live": { run: { taskId: "t" } } }), null);
	assert.equal(livePartial({ "pi.live": { run: { taskId: "t" }, generation: {} } }), null);
	assert.equal(livePartial({ "pi.live": { run: { taskId: "t" }, generation: { message: {} } } }), null);
	assert.equal(livePartial({ "pi.live": { run: { taskId: "t" }, generation: { message: { content: "no" } } } }), null);
});

test("livePartial projects thinking/text in order, excludes tool calls, and keys by run/attempt/timestamp", () => {
	const live = livePartial(
		docsWith([
			{ type: "thinking", thinking: "abc" },
			{ type: "thinking", text: "fallback" },
			{ type: "text", text: "hi" },
			{ type: "toolCall", id: "c1", name: "read" },
			{ type: "image", data: "zzz" },
			null,
			"junk",
		]),
	);
	assert.deepEqual(live, {
		key: "t1:2:123",
		blocks: [
			{ kind: "thinking", text: "abc" },
			{ kind: "thinking", text: "fallback" },
			{ kind: "text", text: "hi" },
		],
	});
	assert.equal(livePartial(docsWith([], { id: "run-9" }))?.key, "run-9:2:123");
	assert.equal(livePartial(docsWith([], { taskId: 7 }))?.key, "7:2:123");
});

test("livePartial never forwards redacted thinking payloads", () => {
	const live = livePartial(
		docsWith([
			{ type: "thinking", thinking: "SECRET-ONE", redacted: true },
			{ type: "redacted_thinking", data: "SECRET-TWO" },
		]),
	);
	assert.deepEqual(live?.blocks, [
		{ kind: "thinking", text: "", redacted: true },
		{ kind: "thinking", text: "", redacted: true },
	]);
	assert.ok(!JSON.stringify(live).includes("SECRET"));
});

test("livePartial front-caps total text at 64KB with a leading ellipsis", () => {
	const live = livePartial(docsWith([{ type: "thinking", thinking: "x".repeat(70000) }, { type: "text", text: "y".repeat(100) }]));
	assert.ok(live);
	const total = live.blocks.reduce((n, b) => n + b.text.length, 0);
	assert.equal(total, 65536);
	assert.ok(live.blocks[0]!.text.startsWith("…"));
});

test("integration: paced faux partials grow appended-only pre-commit and clear at completion", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-live-partial-"));
	const faux = fauxProvider({ tokensPerSecond: 60, tokenSize: { min: 4, max: 8 } });
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(billionContextExtension());
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const watch = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.getModel().provider, modelId: faux.getModel().id } } });
	const conv = watch;
	try {
		faux.setResponses([
			fauxAssistantMessage(
				[fauxThinking("THINK1 ".repeat(45)), fauxText("reading now ".repeat(4)), fauxToolCall(COMPRESS_TOOL_NAME, { content: "m00001 first turn\nLIVE-SUMMARY" }, { id: "ls1" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxThinking("THINK2 ".repeat(35)), fauxText("LIVE-FINAL-ANSWER here")]),
		]);
		const seen = await conv.watch(BACKGROUND_CONTEXT);
		seen.start(() => {});
		const snapshots: NonNullable<ReturnType<typeof livePartial>>[] = [];
		const seenJson = new Set<string>();
		const collect = () => {
			const live = livePartial(seen.value.docs as Record<string, unknown>);
			if (!live) return;
			const json = JSON.stringify(live);
			if (!seenJson.has(json)) {
				seenJson.add(json);
				snapshots.push(live);
			}
		};
		try {
			const submission = await conv.submit({ type: "input", content: "stream please" }, BACKGROUND_CONTEXT);
			const deadline = Date.now() + 30000;
			let settled = false;
			void submission.wait(BACKGROUND_CONTEXT).then(() => {
				settled = true;
			});
			while (!settled && Date.now() < deadline) {
				collect();
				await new Promise((r) => setTimeout(r, 25));
			}
			await submission.wait(BACKGROUND_CONTEXT);
			collect();
			// Generation clears at completion: poll briefly for the null.
			let after: ReturnType<typeof livePartial> = livePartial(seen.value.docs as Record<string, unknown>);
			for (let i = 0; after !== null && i < 40; i++) {
				await new Promise((r) => setTimeout(r, 50));
				after = livePartial(seen.value.docs as Record<string, unknown>);
			}
			assert.equal(after, null, "livePartial is null once the run completes");
		} finally {
			await seen.stop();
		}

		assert.ok(snapshots.length >= 3, `expected several live snapshots, got ${snapshots.length}`);
		assert.ok(
			snapshots.some((s) => s.blocks.some((b) => b.kind === "thinking" && b.text.includes("THINK1"))),
			"step-1 thinking reached the projection before commit",
		);
		assert.ok(
			snapshots.some((s) => s.blocks.some((b) => b.kind === "text" && b.text.includes("reading now"))),
			"step-1 text reached the projection before the tool step",
		);
		assert.ok(
			snapshots.some((s) => s.blocks.some((b) => b.kind === "thinking" && b.text.includes("THINK2"))),
			"step-2 thinking reached the projection",
		);
		// Same-key snapshots are appended-only on overlapping blocks. A block-count
		// or kind change under one key (e.g. text appearing after thinking) is a
		// structural reset the server ships as a reset — never a rewrite.
		let resets = 0;
		for (let i = 1; i < snapshots.length; i++) {
			const prev = snapshots[i - 1]!;
			const cur = snapshots[i]!;
			if (prev.key !== cur.key) {
				resets++;
				continue; // new request/step: the key reset replaces all text, no prefix guarantee
			}
			let structural = cur.blocks.length !== prev.blocks.length;
			const common = Math.min(cur.blocks.length, prev.blocks.length);
			for (let j = 0; j < common; j++) {
				if (cur.blocks[j]!.kind !== prev.blocks[j]!.kind) {
					structural = true;
					continue;
				}
				assert.ok(cur.blocks[j]!.text.startsWith(prev.blocks[j]!.text), `snapshot ${i} block ${j}: text shrank or rewrote under one key`);
			}
			if (structural) resets++;
		}
		assert.ok(resets >= 1 || new Set(snapshots.map((s) => s.key)).size > 1, "the step boundary reset the key");
		// LS-4 measure: live snapshot sizes over the stream.
		const sizes = snapshots.map((s) => Buffer.byteLength(JSON.stringify(s)));
		const metrics = {
			snapshots: snapshots.length,
			avgLiveBytes: Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length),
			maxLiveBytes: Math.max(...sizes),
			distinctKeys: new Set(snapshots.map((s) => s.key)).size,
		};
		console.log("LS4METRICS " + JSON.stringify(metrics));
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});

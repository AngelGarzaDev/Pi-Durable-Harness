// End to end app-side AVC recording: a real Harness with a scripted (faux) model calls dummy write/bash
// tools, and the AVC extension (src/avc.ts) must post one record per finished tool — with the real
// conversationId, the assistant EntryId committed in session.sqlite, and the toolCallIds — plus a
// snapshot at run end. The runner is a capturing fake fetch; the runner side itself is covered by
// tests/runner-avc.test.ts and the htpc HTTP smoke.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { obj, str } from "@earendil-works/pi-schema";
import { avcExtension } from "../src/avc.ts";

function waitFor(read: () => unknown, ms = 15_000): Promise<unknown> {
	const end = Date.now() + ms;
	const poll = async (): Promise<unknown> => {
		const v = read();
		if (v !== undefined) return v;
		if (Date.now() > end) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 50));
		return poll();
	};
	return poll();
}

const dummyWrite = defineTool({
	name: "write",
	description: "Write a file (test dummy).",
	parameters: obj({ path: str({ minLength: 1 }), content: str({ maxLength: 8000 }) }),
	async execute() {
		return { output: [{ type: "text" as const, text: "written" }], isError: false };
	},
});

const dummyBash = defineTool({
	name: "bash",
	description: "Run a bash command (test dummy).",
	parameters: obj({ command: str({ minLength: 1 }) }),
	async execute() {
		return { output: [{ type: "text" as const, text: "ran" }], isError: false };
	},
});

interface Post {
	url: string;
	headers: Record<string, string>;
	body: Record<string, unknown>;
}

test("end to end: a real harness run records write+bash and snapshots, with ids from the committed entries", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-avc-harness-"));
	const posts: Post[] = [];
	const errors: string[] = [];
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(defineExtension({ name: "dummy-tools", tools: [dummyWrite, dummyBash] }));
	registry.install(avcExtension({
		runnerUrl: "http://runner:7000",
		runnerToken: "tok",
		scopeOf: () => ({ folder: "avc-live", orchestrator: false }),
		fetchImpl: (async (url: string | URL, init?: RequestInit) => {
			posts.push({
				url: String(url),
				headers: (init?.headers ?? {}) as Record<string, string>,
				body: JSON.parse(String(init?.body)) as Record<string, unknown>,
			});
			return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
		}) as typeof fetch,
		onError: (m) => errors.push(m),
	}));
	const storage = await openNodeSqliteStorage(join(dir, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	try {
		const model = faux.getModel();
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "notes/hello.txt", content: "one\ntwo\n" }, { id: "call_write_1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("bash", { command: "printf done > out.txt" }, { id: "call_bash_1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("all done now"),
		]);
		const watch = await root.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await root.submit({ type: "input", content: "make the files" }, BACKGROUND_CONTEXT);
			await waitFor(() => (JSON.stringify(watch.value.entries).includes("all done now") ? true : undefined));
			await waitFor(() => (posts.some((p) => p.url.endsWith("/v1/avc/snapshot")) ? true : undefined));

			assert.deepEqual(errors, [], "no recording errors expected");
			const records = posts.filter((p) => p.url === "http://runner:7000/v1/avc/record");
			const snapshots = posts.filter((p) => p.url === "http://runner:7000/v1/avc/snapshot");
			assert.equal(records.length, 2, `expected 2 record posts, got ${JSON.stringify(posts.map((p) => p.url))}`);
			const ensures = posts.filter((p) => p.url === "http://runner:7000/v1/avc/ensure");
			assert.ok(ensures.length >= 1, "workspace ensured before the run's tools");
			assert.ok(posts.indexOf(ensures[0]!) < posts.indexOf(records[0]!), "ensure posts before the first record");
			assert.equal(ensures[0]?.body.conversationId, String(root.id));
			assert.equal(ensures[0]?.body.workspace, "/workspace/avc-live");

			const writeRec = records[0]?.body;
			assert.equal(writeRec?.conversationId, String(root.id));
			assert.equal(writeRec?.workspace, "/workspace/avc-live");
			assert.equal(writeRec?.toolCallId, "call_write_1");
			assert.equal(writeRec?.toolName, "write");
			assert.equal(writeRec?.path, "notes/hello.txt");
			assert.equal(typeof writeRec?.entryId, "string");
			assert.ok(String(writeRec?.entryId).length > 0, "assistant entry id present");
			// The entryId is a real committed entry in this conversation's transcript.
			assert.ok(
				JSON.stringify(watch.value.entries).includes(String(writeRec?.entryId)),
				"record entryId exists in the committed entries",
			);

			const bashRec = records[1]?.body;
			assert.equal(bashRec?.toolCallId, "call_bash_1");
			assert.equal(bashRec?.toolName, "bash");
			assert.equal(bashRec?.path, undefined, "bash records pathless (runner-side scan finds the change)");

			for (const rec of records) {
				const headers = rec.headers;
				assert.equal(headers.authorization, "Bearer tok");
				assert.deepEqual(JSON.parse(headers["x-confine"] ?? "{}"), { folder: "avc-live", orchestrator: false });
			}

			assert.equal(snapshots.length, 1, "one run-end snapshot post");
			assert.equal(snapshots[0]?.body.conversationId, String(root.id));
			assert.equal(snapshots[0]?.body.workspace, "/workspace/avc-live");
			assert.equal(typeof snapshots[0]?.body.entryId, "string");
			assert.ok(String(snapshots[0]?.body.entryId).length > 0);
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});

// Live AVC recording test against the real Meta provider — runs ONLY when
// META_API_KEY is present in the environment (injected by the operator, e.g.
// `portal secret set meta_api_key` + a secrets-injecting runner; never committed
// or printed). Skipped otherwise.
//
// Model rule (user directive, 2026-12-10): live tests use Meta Ember 1.1
// ONLY — model id `muse-ember-1.1` from @earendil-works/pi-ai/providers/meta.
// No other model may be substituted; if that exact model is unavailable the
// test fails rather than falling back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { metaProvider } from "@earendil-works/pi-ai/providers/meta";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { obj, str } from "@earendil-works/pi-schema";
import { avcExtension } from "../src/avc.ts";

const LIVE_MODEL_ID = "muse-ember-1.1";
const live = process.env.AVC_LIVE_META === "1" && !!process.env.META_API_KEY;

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

interface Post { url: string; headers: Record<string, string>; body: Record<string, unknown> }

function waitFor(read: () => unknown, ms = 150_000): Promise<unknown> {
	const end = Date.now() + ms;
	const poll = async (): Promise<unknown> => {
		const v = read();
		if (v !== undefined) return v;
		if (Date.now() > end) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 250));
		return poll();
	};
	return poll();
}

test("live: Meta Ember 1.1 (muse-ember-1.1) tool calls are recorded by the AVC extension", {
	skip: live ? false : "needs AVC_LIVE_META=1 and META_API_KEY in env (inject secrets out-of-band; never commit)",
	timeout: 240_000,
}, async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-avc-live-"));
	const posts: Post[] = [];
	const errors: string[] = [];

	const provider = metaProvider();
	const model = provider.getModels().find((m) => m.id === LIVE_MODEL_ID);
	assert.ok(model, `Meta provider must offer the strict live model ${LIVE_MODEL_ID}`);
	assert.equal(model.id, LIVE_MODEL_ID);

	const models = createModels();
	models.setProvider(provider);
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
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "meta", modelId: LIVE_MODEL_ID } } });
		const watch = await root.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await root.submit({
				type: "input",
				content:
					"Use your tools: first call write with path \"notes/hello.txt\" and content \"one\\ntwo\\n\", " +
					"then call bash with command \"printf done > out.txt\", then reply with exactly: done",
			}, BACKGROUND_CONTEXT);
			await waitFor(() => (posts.some((p) => p.url.endsWith("/v1/avc/snapshot")) ? true : undefined));

			assert.deepEqual(errors, [], "no recording errors expected");
			const records = posts.filter((p) => p.url === "http://runner:7000/v1/avc/record");
			const snapshots = posts.filter((p) => p.url === "http://runner:7000/v1/avc/snapshot");
			assert.ok(records.length >= 1, `expected at least one record post from the live model, got ${JSON.stringify(posts.map((p) => p.url))}`);
			assert.ok(snapshots.length >= 1, "expected a run-end snapshot post");

			const transcript = JSON.stringify(watch.value.entries);
			for (const rec of records) {
				assert.equal(rec.body.conversationId, String(root.id));
				assert.equal(rec.body.workspace, "/workspace/avc-live");
				assert.equal(typeof rec.body.entryId, "string");
				assert.ok(String(rec.body.entryId).length > 0, "assistant entry id present");
				assert.ok(transcript.includes(String(rec.body.entryId)), "record entryId exists in the committed entries");
				assert.equal(typeof rec.body.toolCallId, "string");
				assert.ok(String(rec.body.toolCallId).length > 0, "toolCallId present");
				assert.equal(rec.headers.authorization, "Bearer tok");
			}
			const writeRec = records.find((r) => r.body.toolName === "write");
			assert.ok(writeRec, "live model must issue a write tool call in this test");
			assert.equal(writeRec.body.path, "notes/hello.txt");
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});

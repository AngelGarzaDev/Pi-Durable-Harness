// Keep-going must still run in a chat that also has answer review on. Regression test for the
// first-result-wins interference: reviewExtension is installed before keepGoingExtension (harness.ts),
// so a review PASS used to end the run without keep-going ever deciding. The review task now applies
// the precomputed keep-going decision when the answer stands (PASS or reviewer error).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { registerApiProvider, unregisterApiProviders } from "@earendil-works/pi-ai/compat";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { KeepGoingSettings, keepGoingExtension } from "../src/agent/keep-going-hook.ts";
import { ReviewSettings, reviewExtension } from "../src/agent/review.ts";

async function waitFor(read: () => unknown, ms = 15000, what = "thing"): Promise<void> {
	const end = Date.now() + ms;
	for (;;) {
		if (read()) return;
		if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 50));
	}
}

// One conversation, one submit. responses are consumed in order by the chat model, including review calls.
async function runOnce(opts: { review: boolean; keepGoing: boolean; responses: string[] }): Promise<string> {
	const dir = mkdtempSync(join(tmpdir(), "pdw-kgreview-"));
	const kg = new KeepGoingSettings(dir);
	const reviews = new ReviewSettings(dir);
	// completeSimple (used by ReviewTask) dispatches through pi-ai's compat api registry, keyed by model.api,
	// which fauxProvider() does not populate — so build the core/provider pair the same way fauxProvider does
	// and register the core's streams under a unique api id for this scenario.
	const apiId = `faux-kg-${Math.random().toString(36).slice(2, 10)}`;
	const core = createFauxCore({ api: apiId, provider: "faux-kg" });
	registerApiProvider({ api: core.api, stream: core.stream, streamSimple: core.streamSimple }, apiId);
	const models = createModels();
	models.setProvider(createProvider({
		id: core.provider,
		auth: { apiKey: { name: "Faux", resolve: async () => ({ auth: {} }) } },
		models: core.models,
		api: { stream: core.stream, streamSimple: core.streamSimple, fetchDeferred: core.fetchDeferred, cancelDeferred: core.cancelDeferred },
	}));
	const registry = createRegistry();
	// Same install order as src/agent/harness.ts: review first, handing it the keep-going settings.
	registry.install(reviewExtension(reviews, kg));
	registry.install(keepGoingExtension(kg));
	const storage = await openNodeSqliteStorage(join(dir, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	try {
		const model = core.getModel();
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
		const id = Number(root.id);
		if (opts.review) reviews.update(id, { on: true });
		kg.update(id, { on: opts.keepGoing, maxContinues: 1 });
		const watch = await root.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			core.setResponses(opts.responses.map((r) => fauxAssistantMessage(r)));
			const json = () => JSON.stringify(watch.value.entries);
			await root.submit({ type: "input", content: "do the task" }, BACKGROUND_CONTEXT);
			await waitFor(() => json().includes("half") || json().includes("finished") || json().includes("bad"), 15000, "first answer");
			// Settle: the verdict is in and entries have stopped changing (with the stop note, that is final;
			// without one, require a longer quiet stretch). pi.live.run is not a reliable idle signal:
			// it can be absent between generations and linger under load.
			let last = "", stable = 0;
			try {
				await waitFor(() => {
					const j = json();
					if (j === last) stable++; else { last = j; stable = 0; }
					return j.includes("answer-review") && (j.includes("keep-going-stop") ? stable >= 2 : stable >= 6);
				}, 20000, "settled");
			} catch (error) {
				console.log("SETTLE TIMEOUT live=", JSON.stringify((watch.value.docs as Record<string, any>)["pi.live"] ?? null).slice(0, 400), "tail=", json().slice(-600));
				throw error;
			}
			return json();
		} finally {
			await watch.stop();
		}
	} finally {
		unregisterApiProviders(apiId);
		await harness.close(BACKGROUND_CONTEXT);
	}
}

test("review PASS + keep-going on: an unfinished answer continues", async () => {
	const json = await runOnce({
		review: true, keepGoing: true,
		responses: ["half way there", "PASS", "second part finished\nDONE", "PASS"],
	});
	assert.ok(json.includes("second part finished"), "the continuation answer ran after the PASS");
	assert.ok(json.includes("keep-going-stop"), "the stop note was written when the continuation ended with DONE");
});

test("review PASS + keep-going on: a DONE answer stops with the note and does not continue", async () => {
	const json = await runOnce({
		review: true, keepGoing: true,
		responses: ["finished already\nDONE", "PASS", "SHOULD NOT APPEAR"],
	});
	assert.equal(json.includes("SHOULD NOT APPEAR"), false, "no continuation after DONE");
	assert.ok(json.includes("keep-going-stop"), "the stop note was written");
});

test("review PASS + keep-going off: unchanged (no continuation, no stop note)", async () => {
	const json = await runOnce({
		review: true, keepGoing: false,
		responses: ["half way there", "PASS", "SHOULD NOT APPEAR"],
	});
	assert.equal(json.includes("SHOULD NOT APPEAR"), false);
	assert.equal(json.includes("keep-going-stop"), false, "no keep-going note when keep-going is off");
});

test("review FAIL + keep-going on: the retry runs, then keep-going decides the retry answer", async () => {
	const json = await runOnce({
		review: true, keepGoing: true,
		responses: ["bad answer half done", "FAIL: it is wrong", "retry half way", "now finished\nDONE"],
	});
	assert.ok(json.includes("retry half way"), "the review retry answer ran");
	assert.ok(json.includes("now finished"), "keep-going continued the unfinished retry answer");
});

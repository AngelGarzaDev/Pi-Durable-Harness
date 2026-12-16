// The browser tool (src/integrations/browser.ts): the folder switch check, the runner call, and an end-to-end run with a
// scripted (faux) model where the runner is a fake fetch. No real browser, runner or model call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { BROWSER_TOOL, browserExtension, browserRun } from "../src/integrations/browser.ts";
import { checkWorkspaceConfig } from "../src/folders/workspace-config.ts";

test("browserRun: with the switch off it refuses without calling the runner", async () => {
	let calls = 0;
	const r = await browserRun(
		{ runnerUrl: "http://runner", runnerToken: "t", enabled: () => false, fetchImpl: (async () => { calls++; throw new Error("must not run"); }) as typeof fetch },
		"1",
		["snapshot"],
	);
	assert.equal(r.isError, true);
	assert.match(r.output, /browser is off/);
	assert.doesNotMatch(r.output, /Orchestrator/);
	assert.equal(calls, 0);
});

test("browserRun: with the switch on it posts args and the scope, and returns the runner output", async () => {
	let url = "";
	let init: RequestInit | undefined;
	const r = await browserRun(
		{
			runnerUrl: "http://runner:7000",
			runnerToken: "sekret",
			enabled: () => true,
			scopeOf: () => ({ folder: "work", orchestrator: true }),
			fetchImpl: (async (u: string, i: RequestInit) => { url = u; init = i; return new Response(JSON.stringify({ ok: true, output: "snapshot: @e1 link" }), { headers: { "content-type": "application/json" } }); }) as typeof fetch,
		},
		"42",
		["open", "https://example.com"],
	);
	assert.deepEqual(r, { output: "snapshot: @e1 link", isError: false });
	assert.equal(url, "http://runner:7000/v1/browser");
	const headers = init?.headers as Record<string, string>;
	assert.equal(headers.authorization, "Bearer sekret");
	assert.deepEqual(JSON.parse(String(headers["x-confine"])), { folder: "work", orchestrator: true });
	assert.deepEqual(JSON.parse(String(init?.body)), { args: ["open", "https://example.com"], conversationId: "42" });
});

test("browserRun: a runner failure and a network failure both surface as tool errors", async () => {
	const base = { runnerUrl: "http://runner", runnerToken: "t", enabled: () => true };
	const failed = await browserRun({ ...base, fetchImpl: (async () => new Response(JSON.stringify({ ok: false, output: "not allowed: auth" }))) as typeof fetch }, "1", ["auth"]);
	assert.deepEqual(failed, { output: "not allowed: auth", isError: true });
	const down = await browserRun({ ...base, fetchImpl: (async () => { throw new Error("refused"); }) as typeof fetch }, "1", ["snapshot"]);
	assert.equal(down.isError, true);
	assert.match(down.output, /browser failed: refused/);
});

test("workspace config: the legacy browser switch folds into internet", () => {
	const global = { modelId: "big", contextLimit: 100000, maxTurns: 50 };
	const lookup = (id: string) => (id === "big" ? { id, name: id, contextWindow: 200000 } : undefined);
	assert.deepEqual(checkWorkspaceConfig({ browser: true }, global, lookup), { config: { internet: true } });
	assert.deepEqual(checkWorkspaceConfig({ browser: false }, global, lookup), { config: { internet: false } });
	assert.deepEqual(checkWorkspaceConfig({}, global, lookup), { config: {} }, "no browser field means no browser");
	assert.deepEqual(checkWorkspaceConfig({ browser: "yes" }, global, lookup), { config: {} }, "a non-boolean legacy browser value is ignored");
});

async function waitFor<T>(read: () => T | undefined, ms = 15000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = read();
		if (v !== undefined) return v;
		if (Date.now() > end) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 50));
	}
}

test("end to end: the model calls browser, the fake runner answers, and the reply lands in the transcript", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-browser-app-"));
	const seen: unknown[] = [];
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(browserExtension({
		runnerUrl: "http://runner",
		runnerToken: "t",
		enabled: () => true,
		fetchImpl: (async (_u: string, i: RequestInit) => { seen.push(JSON.parse(String(i.body))); return new Response(JSON.stringify({ ok: true, output: "Example Domain" }), { headers: { "content-type": "application/json" } }); }) as typeof fetch,
	}));
	const storage = await openNodeSqliteStorage(join(dir, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	try {
		const model = faux.getModel();
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall(BROWSER_TOOL, { args: ["open", "https://example.com"] }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("The page says Example Domain."),
		]);
		const watch = await root.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await root.submit({ type: "input", content: "open example.com" }, BACKGROUND_CONTEXT);
			await waitFor(() => (JSON.stringify(watch.value.entries).includes("The page says Example Domain.") ? true : undefined));
			assert.deepEqual(seen, [{ args: ["open", "https://example.com"], conversationId: String(root.id) }]);
			assert.ok(JSON.stringify(watch.value.entries).includes("Example Domain"), "the runner output is in the transcript");
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});

test("browserRun: a confined (orchestrator:false) chat still calls the runner — browser needs only the folder switch", async () => {
	let scope: unknown;
	const r = await browserRun(
		{
			runnerUrl: "http://runner:7000", runnerToken: "t", enabled: () => true,
			scopeOf: () => ({ folder: "work", orchestrator: false }),
			fetchImpl: (async (_u: string, i: RequestInit) => { scope = JSON.parse(String((i.headers as Record<string, string>)["x-confine"])); return new Response(JSON.stringify({ ok: true, output: "ok" }), { headers: { "content-type": "application/json" } }); }) as typeof fetch,
		},
		"7", ["open", "https://example.com"],
	);
	assert.equal(r.isError, false);
	assert.deepEqual(scope, { folder: "work", orchestrator: false });
});

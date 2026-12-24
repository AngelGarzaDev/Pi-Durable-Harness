// TTS-MODEL-PROBE: probe parsing/fallbacks/sanitizing, UI + sidecar pins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { probeTtsModels, sanitizeProbedModelId } from "../src/integrations/voice.ts";

function fakeFetch(routes: Record<string, unknown>): typeof fetch {
	return (async (url: unknown) => {
		const u = String(url);
		for (const [suffix, body] of Object.entries(routes)) {
			if (u.endsWith(suffix)) return { ok: true, json: async () => body } as Response;
		}
		return { ok: false, json: async () => ({}) } as Response;
	}) as typeof fetch;
}

test("probe parses /v1/models ids and sanitizes path-style ids", async () => {
	const fake = fakeFetch({ "/v1/models": { data: [{ id: "chatterbox-turbo" }, { id: "/models/chatterbox.gguf" }, { id: "!!!" }] } });
	const r = await probeTtsModels("http://tts.test:8085/", fake);
	assert.equal(r.reachable, true);
	assert.deepEqual(r.models, ["chatterbox-turbo", "chatterbox"]);
});

test("probe falls back to /props model_path", async () => {
	const fake = fakeFetch({ "/props": { model_path: "/models/turbo.gguf" } });
	const r = await probeTtsModels("http://tts.test:8085", fake);
	assert.equal(r.reachable, true);
	assert.deepEqual(r.models, ["turbo"]);
});

test("probe reports unreachable with no models when endpoints fail or base is empty", async () => {
	const r = await probeTtsModels("http://tts.test:8085", fakeFetch({}));
	assert.deepEqual(r, { models: [], reachable: false });
	const throwing = (async () => { throw new Error("must not be called for empty base"); }) as unknown as typeof fetch;
	assert.deepEqual(await probeTtsModels("", throwing), { models: [], reachable: false });
});

test("sanitizeProbedModelId makes saved-model tokens or undefined", () => {
	assert.equal(sanitizeProbedModelId("/a/b/My Model.GGUF"), "My-Model");
	assert.equal(sanitizeProbedModelId("chatterbox-turbo"), "chatterbox-turbo");
	assert.equal(sanitizeProbedModelId(123), undefined);
	assert.equal(sanitizeProbedModelId(""), undefined);
	assert.equal(sanitizeProbedModelId("!!!"), undefined);
});

test("probe falls through to /props when /v1/models parses but yields no usable models", async () => {
	const fake = fakeFetch({ "/v1/models": {}, "/props": { model_path: "/m/turbo.gguf" } });
	const r = await probeTtsModels("http://tts.test:8085", fake);
	assert.equal(r.reachable, true);
	assert.deepEqual(r.models, ["turbo"]);
});

test("probe parses {models:[{id}]} entries", async () => {
	const fake = fakeFetch({ "/v1/models": { models: [{ id: "alpha" }, { id: "beta" }] } });
	const r = await probeTtsModels("http://tts.test:8085", fake);
	assert.deepEqual(r.models, ["alpha", "beta"]);
});

test("probe fetches with manual redirect and an abort signal", async () => {
	let captured: { redirect?: string; signal?: unknown } | undefined;
	const fake = (async (url: unknown, init?: { redirect?: string; signal?: unknown }) => { captured = init; return { ok: true, json: async () => ({ data: [{ id: "x1" }] }) } as Response; }) as unknown as typeof fetch;
	const r = await probeTtsModels("http://tts.test:8085", fake);
	assert.deepEqual(r.models, ["x1"]);
	assert.equal(captured?.redirect, "manual");
	assert.ok(captured?.signal instanceof AbortSignal);
});

test("probe rejects oversize bodies over the 256 KiB cap", async () => {
	const big = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(300 * 1024)); c.close(); } });
	const fake = (async () => ({ ok: true, body: big }) as unknown as Response) as typeof fetch;
	const r = await probeTtsModels("http://tts.test:8085", fake);
	assert.deepEqual(r, { models: [], reachable: false });
});

test("server /tts-models route is dispatched after auth-near voice-sample routes with configured flag", () => {
	const server = readFileSync("src/server.ts", "utf8");
	assert.ok(server.includes("url.pathname === \"/tts-models\""));
	assert.ok(server.includes("configured: !!urls.ttsUrl"));
	assert.ok(server.indexOf("url.pathname === \"/tts-models\"") < server.indexOf("url.pathname === \"/voice-sample\""));
});
test("sidecar serves /v1/models pinned by source and compose env", () => {
	const app = readFileSync("services/chatterbox/app.py", "utf8");
	assert.ok(app.includes("path == \"/v1/models\""));
	assert.ok(app.includes("CHATTERBOX_MODEL_NAME"));
	const compose = readFileSync("compose.yaml", "utf8");
	assert.ok(compose.includes("CHATTERBOX_MODEL_NAME"));
});

test("Voice panel dropdown and probe wiring are present", () => {
	const html = readFileSync("public/index.html", "utf8");
	assert.ok(html.includes("id=\"ttspick\""));
	assert.ok(html.includes("id=\"ttsmodelhint\""));
	const app = readFileSync("public/app.js", "utf8");
	assert.ok(app.includes("/tts-models"));
	assert.ok(app.includes("probeTtsModelList"));
});

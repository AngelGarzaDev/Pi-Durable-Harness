// PLAN PROV1: custom OpenAI-compatible providers. Definitions validate and persist as
// non-secret providers.json; the optional key lives only in the encrypted store under
// <id>_api_key; the compiled pi-ai provider resolves auth stored-first then env; the
// providers.* handlers save/test/remove against a loopback /models server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createModels } from "@earendil-works/pi-ai";
import { FileCredentialStore, LayeredCredentialStore, checkProviderKeyFormat, clearProviderKey, providerStatus, setProviderKey } from "../src/secrets/credentials.ts";
import { SecretStore, secretsFile } from "../src/secrets/secret-store.ts";
import { CustomProviderStore, checkCustomBaseUrl, checkCustomProviderDef, compileCustomProvider, testCustomProviderConnection, type CustomProviderDef } from "../src/providers/custom-providers.ts";
import { isCustomProviderSecretName, isRegisteredCustomProviderId, loadSettings, providerOf, saveSettings, unregisterCustomProviderId } from "../src/chats/settings.ts";
import { isPairSecretName } from "../src/git/github-repos.ts";
import { listModels, modelInfo } from "../src/agent/harness.ts";
import { handleAuthClear, handleAuthSet, handleProvidersRemove, handleProvidersSet, handleProvidersTest } from "../src/ws/handlers-system.ts";
import { validateClientMessage } from "../src/ws/validate.ts";

const KEY = "sk-custom-test-key-3456";

function fresh() {
	const dir = mkdtempSync(join(tmpdir(), "pdw-prov-"));
	const secrets = new SecretStore(dir, randomBytes(32));
	const credentials = new LayeredCredentialStore(new FileCredentialStore(join(dir, "credentials.json")), secrets);
	const models = createModels({ credentials });
	return { dir, secrets, credentials, models };
}

const DEF: CustomProviderDef = { id: "provone", name: "Prov One", baseUrl: "https://api.example.com/v1", models: ["model-a", "model-b"] };

test("checkCustomProviderDef normalizes and refuses bad shapes with the handler messages", () => {
	const ok = checkCustomProviderDef({ id: " provone ", name: " Prov One ", baseUrl: "https://api.example.com/v1///", models: [" model-a ", "model-a", "model-b"], contextWindow: 200000 });
	assert.deepEqual(ok, { ok: true, def: { id: "provone", name: "Prov One", baseUrl: "https://api.example.com/v1", models: ["model-a", "model-b"], contextWindow: 200000 } });
	assert.match(checkCustomProviderDef({ ...DEF, id: "anthropic" }).ok === false ? "lowercase slug" : "", /lowercase slug/);
	assert.equal(checkCustomProviderDef({ ...DEF, id: "Bad-Id" }).ok, false);
	assert.equal(checkCustomProviderDef({ ...DEF, id: "a" }).ok, false);
	assert.deepEqual(checkCustomProviderDef({ ...DEF, models: [] }), { ok: false, error: "Add at least one model id." });
	assert.deepEqual(checkCustomProviderDef({ ...DEF, baseUrl: "ftp://api.example.com/v1" }), { ok: false, error: "Provider base URL must be a valid http(s) URL." });
	assert.deepEqual(checkCustomProviderDef({ ...DEF, baseUrl: "https://user:pass@api.example.com/v1" }).ok, false);
	assert.deepEqual(checkCustomProviderDef({ ...DEF, contextWindow: 1.5 }), { ok: false, error: "Context window must be a whole number between 1000 and 4000000." });
	assert.deepEqual(checkCustomProviderDef({ ...DEF, maxTokens: 0 }), { ok: false, error: "Max tokens must be a whole number between 1 and 1000000." });
	assert.deepEqual(checkCustomBaseUrl("http://127.0.0.1:11434/v1/"), { ok: true, url: "http://127.0.0.1:11434/v1" });
	assert.equal(checkCustomProviderDef({ ...DEF, baseUrl: "https://api.example.com/v1?x=1" }).ok, false, "a query string is refused");
	assert.equal(checkCustomProviderDef({ ...DEF, baseUrl: "https://api.example.com/v1#frag" }).ok, false, "a fragment is refused");
	assert.equal(isCustomProviderSecretName("groq_api_key"), true, "the shape-based exclusion covers unregistered custom ids");
	assert.equal(isPairSecretName("groq_api_key"), false);
});

test("the store persists providers.json, reloads it, and skips corrupt or invalid entries", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-provstore-"));
	const store = new CustomProviderStore(dir);
	try {
		store.set(DEF);
		assert.equal(isRegisteredCustomProviderId("provone"), true);
		const reloaded = new CustomProviderStore(dir);
		try {
			assert.deepEqual(reloaded.list(), [DEF]);
		} finally {
			reloaded.dispose();
		}
		writeFileSync(join(dir, "providers.json"), "{not json");
		assert.deepEqual(new CustomProviderStore(dir).list(), [], "corrupt file starts empty");
		writeFileSync(join(dir, "providers.json"), JSON.stringify({ providers: [DEF, { id: "anthropic", baseUrl: "https://x.example.com", models: ["m"] }, 42] }));
		const partial = new CustomProviderStore(dir);
		try {
			assert.deepEqual(partial.list(), [DEF], "invalid entries are skipped individually");
		} finally {
			partial.dispose();
		}
	} finally {
		store.dispose();
	}
});

test("the compiled provider carries the manual models and resolves auth stored-first, then env", async () => {
	const provider = compileCustomProvider(DEF);
	assert.equal(DEF.id, "provone");
	const auth = provider.auth.apiKey;
	assert.ok(auth);
	const signal = new AbortController().signal;
	const envCtx = { env: async (name: string) => (name === "PROVONE_API_KEY" ? "env-key-123" : undefined), fileExists: async () => false };
	assert.deepEqual(await auth.resolve({ ctx: envCtx, credential: undefined, signal }), { auth: { apiKey: "env-key-123" }, source: "PROVONE_API_KEY" });
	assert.deepEqual(await auth.resolve({ ctx: envCtx, credential: { type: "api_key", key: "stored-key-9" }, signal }), { auth: { apiKey: "stored-key-9" }, env: undefined, source: "stored credential" });
	assert.equal(await auth.resolve({ ctx: { env: async () => undefined, fileExists: async () => false }, credential: undefined, signal }), undefined);
	const loggedIn = await auth.login?.({ signal, prompt: async (prompt) => { assert.equal(prompt.type, "secret"); return "typed-key-1"; }, notify: () => {} });
	assert.deepEqual(loggedIn, { type: "api_key", key: "typed-key-1" });
	const models = createModels({ credentials: fresh().credentials });
	models.setProvider(provider);
	const model = models.getModel("provone", "model-a");
	assert.ok(model);
	assert.equal(model.api, "openai-completions");
	assert.equal(model.provider, "provone");
	assert.equal(model.baseUrl, "https://api.example.com/v1");
	assert.equal(model.contextWindow, 128000);
	assert.equal(model.maxTokens, 8192);
	assert.equal(model.reasoning, false);
	assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});

test("a custom key is stored encrypted under <id>_api_key and status never returns it", async () => {
	const { dir, secrets, credentials, models } = fresh();
	const store = new CustomProviderStore(dir);
	try {
		store.set(DEF);
		models.setProvider(compileCustomProvider(DEF));
		assert.equal(checkProviderKeyFormat("provone", KEY), undefined);
		assert.match(checkProviderKeyFormat("provone", "has space") ?? "", /spaces/);
		assert.match(checkProviderKeyFormat("provone", "") ?? "", /length|spaces/);
		await setProviderKey(models, "provone", KEY);
		assert.equal(secrets.read("provone_api_key"), KEY);
		assert.deepEqual(await credentials.read("provone"), { type: "api_key", key: KEY });
		assert.deepEqual(await providerStatus(credentials, "provone", false), { source: "browser", hint: "\u20263456" });
		assert.equal(readFileSync(secretsFile(dir), "utf8").includes(KEY), false, "the store file holds no plaintext key");
		assert.equal(readFileSync(join(dir, "providers.json"), "utf8").includes(KEY), false, "providers.json holds no key");
		await clearProviderKey(models, "provone");
		assert.equal(secrets.has("provone_api_key"), false);
	} finally {
		store.dispose();
	}
});

test("registered custom ids join listModels/modelInfo and survive settings save/load", () => {
	const { dir, models } = fresh();
	const store = new CustomProviderStore(dir);
	try {
		store.set(DEF);
		models.setProvider(compileCustomProvider(DEF));
		assert.ok(listModels(models).some((m) => m.provider === "provone" && m.id === "model-b"));
		assert.equal(modelInfo(models, "model-a", "provone")?.contextWindow, 128000);
		assert.equal(modelInfo(models, "model-a")?.provider, "provone", "provider-less lookup searches registered custom ids");
		assert.equal(providerOf({ provider: "provone" }), "provone");
		assert.equal(providerOf({ provider: "bogus" }), "anthropic");
		saveSettings(dir, { provider: "provone", modelId: "model-a", contextLimit: 100000, maxTurns: 3 });
		assert.equal(loadSettings(dir)?.provider, "provone");
	} finally {
		store.dispose();
	}
	assert.equal(providerOf({ provider: "provone" }), "anthropic", "after unregister the saved selection falls back");
});

test("validate mirrors the handler refusals for providers.set/remove/test", () => {
	assert.equal(validateClientMessage({ type: "providers.set", id: "provone", baseUrl: "https://api.example.com/v1", models: ["model-a"] } as never), null);
	assert.match(validateClientMessage({ type: "providers.set", id: "Anthropic", baseUrl: "https://api.example.com/v1", models: ["m"] } as never) ?? "", /lowercase slug/);
	assert.equal(validateClientMessage({ type: "providers.remove", id: "  " } as never), "Provider id must not be empty.");
	assert.equal(validateClientMessage({ type: "providers.test", baseUrl: "" } as never), "Provider base URL must be a valid http(s) URL.");
});

test("testCustomProviderConnection lists models and never needs the key to leave the header", async () => {
	let seenAuth: unknown;
	let seenRedirect: unknown;
	const server = createServer((req, res) => {
		seenAuth = req.headers.authorization;
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ data: [{ id: "m1" }, { id: "m2" }, { id: "m1" }, { nope: 1 }] }));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const port = (server.address() as { port: number }).port;
		assert.deepEqual(await testCustomProviderConnection("http://127.0.0.1:" + port + "/v1/", KEY), { ok: true, models: ["m1", "m2"] });
		assert.equal(seenAuth, "Bearer " + KEY);
		assert.match((await testCustomProviderConnection("http://127.0.0.1:" + port + "/v1", undefined, async (_url: unknown, init?: RequestInit) => { seenRedirect = init?.redirect; return new Response("no", { status: 503 }); })).error ?? "", /HTTP 503/);
		assert.equal(seenRedirect, "error", "the connection test never follows redirects with the key");
	} finally {
		server.close();
	}
});

test("providers.set/test/remove handlers gate on reauth, keep the key out of replies, and unregister on remove", async () => {
	const { dir, secrets, credentials, models } = fresh();
	const customProviders = new CustomProviderStore(dir);
	let seenAuth: unknown;
	const server = createServer((req, res) => {
		seenAuth = req.headers.authorization;
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ data: [{ id: "model-a" }] }));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	const baseUrl = "http://127.0.0.1:" + port + "/v1";
	let seenAuth2: unknown;
	const server2 = createServer((req, res) => {
		seenAuth2 = req.headers.authorization;
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ data: [{ id: "model-a" }] }));
	});
	await new Promise<void>((resolve) => server2.listen(0, "127.0.0.1", resolve));
	const port2 = (server2.address() as { port: number }).port;
	function fakeSocket(reauthed: boolean) {
		const sent: unknown[] = [];
		const socket = {
			sent,
			reauthed: () => reauthed,
			refusal: (what: string) => ({ type: "result", ok: false, reauth: true, error: "Enter the app token again to " + what + "." }),
			settingsPayload: () => ({ type: "settings", customProviders: customProviders.list().map((d) => ({ ...d, hasKey: secrets.has(d.id + "_api_key") })) }),
			authPayload: async () => ({ type: "auth", providers: {} }),
			providerOfMsg: (v: unknown) => v === undefined ? undefined : typeof v === "string" && (v === "anthropic" || v === "openai" || v === "meta" || isRegisteredCustomProviderId(v)) ? v : "__invalid__",
			send: (payload: unknown) => { sent.push(payload); },
		};
		return socket;
	}
	const ctx = { config: { dataDir: dir }, models, credentials, secretStore: secrets, customProviders } as never;
	try {
		const denied = fakeSocket(false);
		await handleProvidersSet(ctx, denied as never, { type: "providers.set", ...DEF, apiKey: KEY } as never);
		assert.deepEqual(customProviders.list(), [], "a refused set saves nothing");
		assert.match(JSON.stringify(denied.sent), /app token again/);
		const socket = fakeSocket(true);
		await handleProvidersSet(ctx, socket as never, { type: "providers.set", ...DEF, baseUrl, apiKey: KEY } as never);
		assert.equal(secrets.read("provone_api_key"), KEY);
		assert.equal(JSON.stringify(socket.sent).includes(KEY), false, "no reply carries the key");
		const setReply = socket.sent[socket.sent.length - 1] as { customProviders: { hasKey: boolean }[] };
		assert.equal(setReply.customProviders[0]?.hasKey, true);
		assert.ok(models.getModel("provone", "model-a"), "the provider is live in Models at once");
		await handleProvidersTest(ctx, socket as never, { type: "providers.test", id: "provone", baseUrl } as never);
		assert.equal(seenAuth, "Bearer " + KEY, "the test used the stored key");
		assert.deepEqual(socket.sent[socket.sent.length - 1], { type: "providers-test", ok: true, models: ["model-a"] });
		assert.equal(JSON.stringify(socket.sent).includes(KEY), false);
		// The stored key is only ever sent to the endpoint it was saved for (reviewer finding 1).
		await handleProvidersTest(ctx, socket as never, { type: "providers.test", id: "provone", baseUrl: "http://127.0.0.1:" + port2 + "/v1" } as never);
		assert.equal(seenAuth2, undefined, "a mismatched base URL receives no stored key");
		assert.deepEqual(socket.sent[socket.sent.length - 1], { type: "providers-test", ok: true, models: ["model-a"] });
		// auth.set/auth.clear reach a registered custom provider through the same key flow.
		await handleAuthSet(ctx, socket as never, { type: "auth.set", provider: "provone", key: "sk-rotated-7777" } as never);
		assert.equal(secrets.read("provone_api_key"), "sk-rotated-7777");
		await handleAuthClear(ctx, socket as never, { type: "auth.clear", provider: "provone" } as never);
		assert.equal(secrets.has("provone_api_key"), false);
		await handleProvidersSet(ctx, socket as never, { type: "providers.set", ...DEF, baseUrl, apiKey: KEY } as never);
		assert.equal(secrets.read("provone_api_key"), KEY);
		// Persist failure is atomic: neither set nor remove changes the definition, the
		// stored key, or the live provider (reviewer finding 2).
		chmodSync(dir, 0o500);
		try {
			await handleProvidersSet(ctx, socket as never, { type: "providers.set", ...DEF, baseUrl, apiKey: "sk-rotated-7777" } as never);
			assert.match(JSON.stringify(socket.sent[socket.sent.length - 1]), /Could not save the custom provider/);
			assert.equal(secrets.read("provone_api_key"), KEY, "a failed save keeps the previous key");
			assert.deepEqual(customProviders.list(), [{ ...DEF, baseUrl }]);
			assert.ok(models.getModel("provone", "model-a"), "a failed save keeps the live provider");
			await handleProvidersRemove(ctx, socket as never, { type: "providers.remove", id: "provone" } as never);
			assert.match(JSON.stringify(socket.sent[socket.sent.length - 1]), /Could not remove the custom provider/);
			assert.deepEqual(customProviders.list(), [{ ...DEF, baseUrl }], "a failed remove keeps the definition");
			assert.equal(secrets.read("provone_api_key"), KEY, "a failed remove keeps the key");
		} finally {
			chmodSync(dir, 0o700);
		}
		// A bad key for a new id rolls back the registration, the definition, and the provider.
		await handleProvidersSet(ctx, socket as never, { type: "providers.set", ...DEF, id: "newprov", baseUrl, apiKey: "has space" } as never);
		assert.match(JSON.stringify(socket.sent[socket.sent.length - 1]) ?? "", /spaces/);
		assert.equal(customProviders.get("newprov"), undefined);
		assert.equal(isRegisteredCustomProviderId("newprov"), false);
		assert.equal(models.getModel("newprov", "model-a"), undefined);
		await handleProvidersRemove(ctx, socket as never, { type: "providers.remove", id: "provone" } as never);
		assert.deepEqual(customProviders.list(), []);
		assert.equal(secrets.has("provone_api_key"), false, "remove deletes the stored key");
		assert.equal(models.getModel("provone", "model-a"), undefined, "remove unregisters the provider");
		assert.equal(isRegisteredCustomProviderId("provone"), false);
	} finally {
		server.close();
		server2.close();
		customProviders.dispose();
		unregisterCustomProviderId("provone");
	}
});

test("the Provider keys panel carries the custom provider form wired to providers.*", () => {
	const root = join(import.meta.dirname, "..");
	const html = readFileSync(join(root, "public/index.html"), "utf8");
	const js = readFileSync(join(root, "public/app.js"), "utf8");
	const stateJs = readFileSync(join(root, "public/state.js"), "utf8");
	for (const id of ["customprovform", "customprov-id", "customprov-name", "customprov-baseurl", "customprov-models", "customprov-context", "customprov-maxtokens", "customprov-key", "customprov-test", "customprov-remove", "customprov-clearkey", "customprov-msg", "customprovider-list"]) assert.match(html, new RegExp("id=\"" + id + "\""));
	for (const needle of ["providers.set", "providers.test", "providers.remove", "auth.clear", "renderCustomProviders", "msg.customProviders"]) assert.ok(js.includes(needle), "app.js wires " + needle);
	assert.ok(stateJs.includes("customProvList"), "state.js declares the custom provider elements");
});

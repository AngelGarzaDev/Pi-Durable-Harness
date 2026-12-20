// Workspace defaults (model, context limit, max rounds, disabled MCP servers): the rules (unit), and the WebSocket path
// against the real server with a runner stub. A folder's fields override the global settings for its chats.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { checkWorkspaceConfig, codemodeOnFor, loadWorkspaceConfigs, resolveSettings, saveWorkspaceConfigs, type WorkspaceConfigs } from "../src/folders/workspace-config.js";
import type { ModelInfo } from "../src/chats/settings.js";
import { freePort } from "./helpers/free-port.ts";

const models: Record<string, ModelInfo> = {
	big: { id: "big", name: "Big", contextWindow: 200000 },
	small: { id: "small", name: "Small", contextWindow: 50000 },
};
const lookup = (id: string) => models[id];
const global = { modelId: "big", contextLimit: 100000, maxTurns: 50 };

test("resolve: folder fields override global, missing fields inherit", () => {
	assert.deepEqual(resolveSettings(global, undefined, lookup), global);
	assert.deepEqual(resolveSettings(global, { maxTurns: 7 }, lookup), { modelId: "big", contextLimit: 100000, maxTurns: 7 });
	assert.deepEqual(resolveSettings(global, { modelId: "small", contextLimit: 40000 }, lookup), { modelId: "small", contextLimit: 40000, maxTurns: 50 });
});

test("resolve: a folder combination that does not fit its model falls back to global with a warning", () => {
	const r = resolveSettings(global, { modelId: "small", contextLimit: 90000 }, lookup);
	assert.equal(r.modelId, "big");
	assert.match(r.warning ?? "", /not valid and are not used/);
});

test("check: null means inherit and is dropped; the combination is checked", () => {
	const ok = checkWorkspaceConfig({ modelId: null, contextLimit: 40000, maxTurns: null, disabledMcp: ["a", "a", "b"] }, global, lookup);
	assert.deepEqual(ok, { config: { contextLimit: 40000, disabledMcp: ["a", "b"] } });
	assert.match((checkWorkspaceConfig({ modelId: "nope" }, global, lookup) as { error: string }).error, /Unknown model/);
	assert.match((checkWorkspaceConfig({ modelId: "small", contextLimit: 90000 }, global, lookup) as { error: string }).error, /window|limit/i);
	assert.match((checkWorkspaceConfig({ maxTurns: 0 }, global, lookup) as { error: string }).error, /Max tool rounds/);
	assert.match((checkWorkspaceConfig({ disabledMcp: "x" }, global, lookup) as { error: string }).error, /list of names/);
	assert.deepEqual(checkWorkspaceConfig({}, global, lookup), { config: {} });
});

test("internet: a boolean, off unless the folder turns it on (security audit D2)", () => {
	assert.deepEqual(checkWorkspaceConfig({ internet: true }, global, lookup), { config: { internet: true } });
	assert.deepEqual(checkWorkspaceConfig({ internet: false }, global, lookup), { config: { internet: false } });
	assert.deepEqual(checkWorkspaceConfig({}, global, lookup), { config: {} }, "no internet field means no network");
	assert.match((checkWorkspaceConfig({ internet: "yes" }, global, lookup) as { error: string }).error, /Internet access must be on or off/);
});

test("voice tools: a boolean, off unless the folder turns it on", () => {
	assert.deepEqual(checkWorkspaceConfig({ voiceTools: true }, global, lookup), { config: { voiceTools: true } });
	assert.deepEqual(checkWorkspaceConfig({ voiceTools: false }, global, lookup), { config: { voiceTools: false } });
	assert.match((checkWorkspaceConfig({ voiceTools: "yes" }, global, lookup) as { error: string }).error, /on or off/);
});

test("codemode: a boolean, on unless the folder turns it off (stored config)", () => {
	assert.deepEqual(checkWorkspaceConfig({ codemode: true }, global, lookup), { config: { codemode: true } });
	assert.deepEqual(checkWorkspaceConfig({ codemode: false }, global, lookup), { config: { codemode: false } });
	assert.deepEqual(checkWorkspaceConfig({}, global, lookup), { config: {} }, "absent codemode stays absent in stored config (effective default on)");
	assert.deepEqual(checkWorkspaceConfig({ codemode: null }, global, lookup), { config: {} }, "null means inherit and is dropped");
	assert.match((checkWorkspaceConfig({ codemode: "yes" }, global, lookup) as { error: string }).error, /Codemode must be on or off/);
	// Store round-trip: a saved boolean loads back; a non-boolean on disk is dropped, not kept.
	const dir = mkdtempSync(join(tmpdir(), "pdw-wcfg-codemode-"));
	const map: WorkspaceConfigs = { coded: { codemode: true } };
	saveWorkspaceConfigs(dir, map);
	assert.deepEqual(loadWorkspaceConfigs(dir), map);
	writeFileSync(join(dir, "workspace-config.json"), JSON.stringify({ coded: { codemode: "yes" }, plain: { codemode: false } }));
	assert.deepEqual(loadWorkspaceConfigs(dir), { plain: { codemode: false } });
});

test("codemodeOnFor: on unless the folder explicitly opts out", () => {
	assert.equal(codemodeOnFor(undefined), true);
	assert.equal(codemodeOnFor({}), true);
	assert.equal(codemodeOnFor({ codemode: true }), true);
	assert.equal(codemodeOnFor({ codemode: false }), false);
});

test("scope: \"folder\" or \"workspace\", absent means folder; legacy orchestrator/browser fold in", () => {
	assert.deepEqual(checkWorkspaceConfig({ scope: "workspace" }, global, lookup), { config: { scope: "workspace" } });
	assert.deepEqual(checkWorkspaceConfig({ scope: "folder" }, global, lookup), { config: { scope: "folder" } });
	assert.deepEqual(checkWorkspaceConfig({}, global, lookup), { config: {} }, "no scope field means confined to the folder");
	assert.match((checkWorkspaceConfig({ scope: "wide" }, global, lookup) as { error: string }).error, /Scope must be "folder" or "workspace"\./);
	assert.match((checkWorkspaceConfig({ scope: true }, global, lookup) as { error: string }).error, /Scope must be "folder" or "workspace"\./);
	// Legacy switches are no longer validated as fields; boolean ones fold into scope/internet via cleanConfig.
	assert.deepEqual(checkWorkspaceConfig({ orchestrator: true }, global, lookup), { config: { scope: "workspace" } });
	assert.deepEqual(checkWorkspaceConfig({ orchestrator: false }, global, lookup), { config: { scope: "folder" } });
	assert.deepEqual(checkWorkspaceConfig({ browser: true }, global, lookup), { config: { internet: true } });
	assert.deepEqual(checkWorkspaceConfig({ browser: false }, global, lookup), { config: { internet: false } });
	assert.deepEqual(checkWorkspaceConfig({ orchestrator: true, browser: true }, global, lookup), { config: { scope: "workspace", internet: true } });
	assert.deepEqual(checkWorkspaceConfig({ orchestrator: "yes" }, global, lookup), { config: {} }, "a non-boolean legacy switch is ignored, not an error");
	assert.deepEqual(checkWorkspaceConfig({ scope: "workspace", orchestrator: false }, global, lookup), { config: { scope: "workspace" } }, "a valid incoming scope wins over the legacy switch");
});

test("store: legacy orchestrator/browser in the file fold to scope/internet on load", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-wcfg-"));
	writeFileSync(join(dir, "workspace-config.json"), JSON.stringify({
		a: { orchestrator: true, browser: true },
		b: { orchestrator: false, internet: false },
		c: { scope: "workspace", orchestrator: false },
		d: { scope: "folder", browser: true },
		e: { maxTurns: 9 },
	}));
	const loaded = loadWorkspaceConfigs(dir);
	assert.deepEqual(loaded, {
		a: { scope: "workspace", internet: true },
		b: { scope: "folder", internet: false },
		c: { scope: "workspace" },
		d: { scope: "folder", internet: true },
		e: { maxTurns: 9 },
	});
	for (const cfg of Object.values(loaded)) {
		assert.equal("orchestrator" in cfg, false);
		assert.equal("browser" in cfg, false);
	}
});

test("pushes without asking: a boolean folder switch, off unless the folder turns it on", () => {
	assert.deepEqual(checkWorkspaceConfig({ pushWithoutAsking: true }, global, lookup), { config: { pushWithoutAsking: true } });
	assert.deepEqual(checkWorkspaceConfig({ pushWithoutAsking: false }, global, lookup), { config: { pushWithoutAsking: false } });
	assert.deepEqual(checkWorkspaceConfig({}, global, lookup), { config: {} }, "no field means pushes ask");
	assert.match((checkWorkspaceConfig({ pushWithoutAsking: "yes" }, global, lookup) as { error: string }).error, /Pushes without asking must be on or off/);
});

test("store: save and load round-trip; bad entries dropped", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-wcfg-"));
	assert.deepEqual(loadWorkspaceConfigs(dir), {});
	const map: WorkspaceConfigs = { notes: { modelId: "small", maxTurns: 9, disabledMcp: ["x"] } };
	saveWorkspaceConfigs(dir, map);
	assert.deepEqual(loadWorkspaceConfigs(dir), map);
	writeFileSync(join(dir, "workspace-config.json"), JSON.stringify({ a: { maxTurns: "9", contextLimit: 5 }, b: [], c: { disabledMcp: [1, "ok"] } }));
	assert.deepEqual(loadWorkspaceConfigs(dir), { a: { contextLimit: 5 }, c: { disabledMcp: ["ok"] } });
});

// ---- WebSocket path ----
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "c".repeat(40);
let child: ChildProcess;
let runner: Server;
let ws: WebSocket;
let dataDir = "";
let cookie = "";
const messages: Record<string, any>[] = [];
const calls: { method: string; args: unknown[] }[] = [];

// Runner stub: every exec succeeds (mkdir); no AGENTS.md is read here.
function runnerHandler(req: IncomingMessage, res: ServerResponse) {
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => {
		if (req.url === "/v1/call") {
			// writeFile for the AGENTS.md save; everything else is refused.
			calls.push(JSON.parse(body));
			res.writeHead(200, { "content-type": "application/json" });
			return void res.end(JSON.stringify({ ok: true, value: null }));
		}
		if (req.url !== "/v1/exec") return void res.writeHead(404).end();
		res.writeHead(200, { "content-type": "application/x-ndjson" });
		// mkdir succeeds; any other command (the AGENTS.md probe) reports "no such file".
		const exitCode = (JSON.parse(body).cmd ?? JSON.parse(body).command ?? [])[0] === "mkdir" ? 0 : 1;
		res.end(JSON.stringify({ t: "done", result: { ok: true, value: { exitCode } } }) + "\n");
	});
}

before(async () => {
	runner = createServer(runnerHandler);
	await new Promise<void>((r) => runner.listen(0, "127.0.0.1", () => r()));
	const runnerPort = (runner.address() as { port: number }).port;
	dataDir = mkdtempSync(join(tmpdir(), "pdw-wcfg-server-"));
	writeFileSync(join(dataDir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dataDir, "token"), TOKEN + "\n");
	writeFileSync(join(dataDir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dataDir, "master_key"), "ab".repeat(32) + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: join(dataDir, "data"),
			ANTHROPIC_API_KEY_FILE: join(dataDir, "key"), APP_TOKEN_FILE: join(dataDir, "token"), RUNNER_TOKEN_FILE: join(dataDir, "runner_token"), MASTER_KEY_FILE: join(dataDir, "master_key"),
			RUNNER_URL: `http://127.0.0.1:${runnerPort}`,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	await new Promise<void>((resolve, reject) => {
		let out = "";
		child.stdout!.on("data", (d) => { out += d; if (out.includes("listening")) resolve(); });
		child.stderr!.on("data", (d) => { out += d; });
		child.on("exit", () => reject(new Error("server exited: " + out)));
	});
	const r = await fetch(`${BASE}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }), redirect: "manual" });
	cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, origin: BASE } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
	for (let end = Date.now() + 15_000; !messages.some((m) => m.type === "open") && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
	messages.length = 0;
});

after(() => { ws?.close(); child?.kill(); runner?.close(); });

async function ask(payload: Record<string, unknown>, type: string): Promise<Record<string, any>> {
	messages.length = 0;
	ws.send(JSON.stringify(payload));
	for (let end = Date.now() + 15_000; Date.now() < end; ) {
		const found = messages.find((m) => m.type === type);
		if (found) return found;
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("no " + type);
}

test("a folder no chat uses cannot get defaults", async () => {
	const reply = await ask({ type: "workspace-config", folder: "nobody", config: { maxTurns: 3 } }, "result");
	assert.equal(reply.error, "No chat uses that folder.");
});

test("bad defaults are refused and nothing is saved", async () => {
	await ask({ type: "new", folder: "cfgws" }, "open");
	const reply = await ask({ type: "workspace-config", folder: "cfgws", config: { maxTurns: 0 } }, "result");
	assert.match(reply.error, /Max tool rounds/);
	// The folder was created by its first chat, which starts with no MCP servers on. The bad defaults were not saved.
	assert.deepEqual(loadWorkspaceConfigs(join(dataDir, "data")).cfgws, { enabledMcp: [] });
});

test("defaults are saved, reported as effective values, and disable MCP names", async () => {
	const got = await ask({ type: "workspace-config", folder: "cfgws", config: { contextLimit: 40000, maxTurns: 7, disabledMcp: ["docs"] } }, "workspace");
	assert.deepEqual(got.config, { contextLimit: 40000, maxTurns: 7, disabledMcp: ["docs"] });
	assert.equal(got.effective.contextLimit, 40000);
	assert.equal(got.effective.maxTurns, 7);
	assert.equal(got.warning, null);
	assert.deepEqual(loadWorkspaceConfigs(join(dataDir, "data")).cfgws, { contextLimit: 40000, maxTurns: 7, disabledMcp: ["docs"] });
});

test("empty defaults clear the folder back to global", async () => {
	const got = await ask({ type: "workspace-config", folder: "cfgws", config: {} }, "workspace");
	assert.deepEqual(got.config, {});
	assert.equal(loadWorkspaceConfigs(join(dataDir, "data")).cfgws, undefined);
	assert.doesNotMatch(readFileSync(join(dataDir, "data", "workspace-config.json"), "utf8"), /cfgws/);
});

test("AGENTS.md save: refused for a folder no chat uses, written to the folder with no length limit", async () => {
	const unknown = await ask({ type: "workspace-agents-save", folder: "nochatagents", text: "x" }, "result");
	assert.equal(unknown.error, "No chat uses that folder.");

	await ask({ type: "new", folder: "agentsws" }, "open");
	const long = "a".repeat(9000); // past the old 8000-character cap: must save in full
	const longSaved = await ask({ type: "workspace-agents-save", folder: "agentsws", text: long }, "workspace-agents");
	assert.equal(longSaved.text, long);

	calls.length = 0;
	const saved = await ask({ type: "workspace-agents-save", folder: "agentsws", text: "Use tabs.\n" }, "workspace-agents");
	assert.equal(saved.folder, "agentsws");
	assert.equal(saved.text, "Use tabs.\n");
	const write = calls.find((c) => c.method === "writeFile");
	assert.ok(write, "runner received writeFile");
	assert.equal(write!.args[0], "/workspace/agentsws/AGENTS.md");
	assert.equal(write!.args[1], "Use tabs.\n");
});

test("pushes without asking: changing the folder switch needs reauth, then every chat in the folder inherits it", async () => {
	// Two chats in one folder, on two sockets: the first socket drives, the second watches for the inheritance.
	await ask({ type: "new", folder: "pushws" }, "open");
	const firstChat = messages.find((m) => m.type === "open")?.conversationId;
	const ws2 = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, origin: BASE } });
	const seen2: Record<string, any>[] = [];
	ws2.on("message", (d) => seen2.push(JSON.parse(String(d))));
	await new Promise<void>((resolve, reject) => { ws2.on("open", () => resolve()); ws2.on("error", reject); });
	const wait2 = async (type: string) => {
		for (let end = Date.now() + 15_000; Date.now() < end; ) {
			const found = seen2.find((m) => m.type === type);
			if (found) return found;
			await new Promise((r) => setTimeout(r, 20));
		}
		throw new Error("no " + type + " on second socket");
	};
	try {
		await wait2("open"); // second socket's default (main) chat; switch it into the folder below
		seen2.length = 0;
		ws2.send(JSON.stringify({ type: "new", folder: "pushws" }));
		const open2 = await wait2("open");
		const secondChat = open2.conversationId;
		assert.notEqual(secondChat, firstChat, "two distinct chats in the folder");
		assert.equal(open2.pushAllow, false, "folder default is off");

		// Locked: turning the folder switch on is refused whole, with a reauth error, and nothing is saved.
		const refused = await ask({ type: "workspace-config", folder: "pushws", config: { pushWithoutAsking: true, enabledMcp: [] } }, "result");
		assert.deepEqual(refused, { type: "result", ok: false, reauth: true, error: "Enter the app token again to change folder push permissions." });
		assert.notEqual(loadWorkspaceConfigs(join(dataDir, "data")).pushws?.pushWithoutAsking, true, "refused save saved nothing");

		// Unlocked: the save lands, and BOTH chats in the folder are told the inherited state.
		ws.send(JSON.stringify({ type: "secrets-reauth", token: TOKEN }));
		for (let end = Date.now() + 15_000; Date.now() < end && !messages.some((m) => m.type === "secrets" && m.reauthed === true); ) await new Promise((r) => setTimeout(r, 20));
		assert.ok(messages.some((m) => m.type === "secrets" && m.reauthed === true), "reauthenticated");
		seen2.length = 0;
		messages.length = 0;
		const got = await ask({ type: "workspace-config", folder: "pushws", config: { pushWithoutAsking: true, enabledMcp: [] } }, "workspace");
		assert.equal(got.config.pushWithoutAsking, true);
		assert.equal(loadWorkspaceConfigs(join(dataDir, "data")).pushws?.pushWithoutAsking, true);
		const inherited2 = await wait2("push-allow");
		assert.deepEqual(inherited2, { type: "push-allow", conversationId: String(secondChat), on: true }, "the other chat in the folder inherits on");
		const inherited1 = messages.find((m) => m.type === "push-allow");
		assert.deepEqual(inherited1, { type: "push-allow", conversationId: String(firstChat), on: true });

		// A freshly opened chat in the folder reports the inherited state with its open frame.
		seen2.length = 0;
		ws2.send(JSON.stringify({ type: "open", conversationId: secondChat }));
		const reopened = await wait2("open");
		assert.equal(reopened.pushAllow, true, "open frame carries the folder setting");

		// Turning it back off (still unlocked) reaches the folder the same way.
		seen2.length = 0;
		const off = await ask({ type: "workspace-config", folder: "pushws", config: { pushWithoutAsking: false, enabledMcp: [] } }, "workspace");
		assert.equal(off.config.pushWithoutAsking, false);
		assert.deepEqual(await wait2("push-allow"), { type: "push-allow", conversationId: String(secondChat), on: false });
	} finally {
		ws2.close();
	}
});

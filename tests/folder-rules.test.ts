// Folder rules are the folder's AGENTS.md (single source). Unit tests for the combine and migration rules, and the
// WebSocket path against the real server with a runner stub that holds one AGENTS.md file per folder.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { AGENTS_HEADER, combineInstructions, stripLegacyBlock, type AgentsRead } from "../src/folders/agents-md.js";
import { FolderRules, loadLegacyRules, type LegacyRules } from "../src/folders/folder-rules.js";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { Conversation } from "@earendil-works/pi-durable";
import { applySettings, modelInfo } from "../src/agent/harness.ts";
import { defaultSettings } from "../src/chats/settings.ts";
import { composeInstructions } from "../src/chats/chat-instructions.ts";
import { SPOKEN_RULE } from "../src/voice/spoken-rule.ts";
import { KEEP_GOING_PROMPT } from "../src/agent/keep-going.ts";
import { freePort } from "./helpers/free-port.ts";

// ---- unit ----

test("combine: folder rules first, chat text second, empty parts left out", () => {
	assert.equal(combineInstructions("Use pnpm.", "Be brief."), "Use pnpm.\n\nBe brief.");
	assert.equal(combineInstructions("Use pnpm.", undefined), "Use pnpm.");
	assert.equal(combineInstructions(undefined, "  Be brief.  "), "Be brief.");
	assert.equal(combineInstructions("  ", "   "), "");
});

test("strip: an AGENTS.md copy from an earlier version is removed from the chat text", () => {
	assert.equal(stripLegacyBlock(`own note\n\n${AGENTS_HEADER}\nold rules`), "own note");
	assert.equal(stripLegacyBlock(`${AGENTS_HEADER}\nold rules`), "");
	assert.equal(stripLegacyBlock("plain note"), "plain note");
});

// Fake runner: one optional AGENTS.md text per folder, plus a switch for write failures.
function fakeDeps(initial: Record<string, string>) {
	const files = new Map(Object.entries(initial));
	const state = { failRead: false, failWrite: false, writes: [] as string[] };
	return {
		files,
		state,
		deps: {
			async read(folder: string): Promise<AgentsRead> {
				if (state.failRead) return { error: "Could not reach the runner." };
				const text = files.get(folder);
				return text === undefined ? { found: false } : { found: true, text };
			},
			async write(folder: string, text: string): Promise<boolean> {
				if (state.failWrite) return false;
				state.writes.push(folder);
				files.set(folder, text);
				return true;
			},
		},
	};
}

function rulesFor(initial: Record<string, string>, legacy: LegacyRules = {}) {
	const fake = fakeDeps(initial);
	const saved: LegacyRules[] = [];
	const rules = new FolderRules(fake.deps, legacy, (map) => saved.push({ ...map }));
	return { ...fake, rules, saved, legacy };
}

test("refresh: reads the file and reports a change only when the text changed", async () => {
	const t = rulesFor({ notes: "v1" });
	assert.equal(t.rules.get("notes"), undefined);
	assert.deepEqual(await t.rules.refresh("notes"), { changed: true });
	assert.equal(t.rules.get("notes"), "v1");
	assert.deepEqual(await t.rules.refresh("notes"), { changed: false }, "same text: nothing to re-apply");
	t.files.set("notes", "v2");
	assert.deepEqual(await t.rules.refresh("notes"), { changed: true }, "an edit reaches the next request");
	assert.equal(t.rules.get("notes"), "v2");
});

test("refresh: a file that was deleted clears the rules", async () => {
	const t = rulesFor({ notes: "v1" });
	await t.rules.refresh("notes");
	t.files.delete("notes");
	assert.deepEqual(await t.rules.refresh("notes"), { changed: true });
	assert.equal(t.rules.get("notes"), undefined);
});

test("refresh: a runner failure keeps the last rules and reports the error", async () => {
	const t = rulesFor({ notes: "v1" });
	await t.rules.refresh("notes");
	t.state.failRead = true;
	t.files.set("notes", "v2");
	const r = await t.rules.refresh("notes");
	assert.equal(r.changed, false);
	assert.equal(r.error, "Could not reach the runner.");
	assert.equal(t.rules.get("notes"), "v1");
});

test("legacy: saved workspace text moves into AGENTS.md once, then is forgotten", async () => {
	const t = rulesFor({}, { notes: "Use pnpm." });
	assert.equal(t.rules.legacyText("notes"), "Use pnpm.");
	assert.deepEqual(await t.rules.refresh("notes"), { changed: true });
	assert.equal(t.files.get("notes"), "Use pnpm.");
	assert.equal(t.rules.get("notes"), "Use pnpm.");
	assert.equal(t.rules.legacyText("notes"), undefined);
	assert.deepEqual(t.saved.at(-1), {});
});

test("legacy: when the write fails the text stays legacy and is retried next time", async () => {
	const t = rulesFor({}, { notes: "Use pnpm." });
	t.state.failWrite = true;
	await t.rules.refresh("notes");
	assert.equal(t.files.has("notes"), false);
	assert.equal(t.rules.legacyText("notes"), "Use pnpm.");
	t.state.failWrite = false;
	await t.rules.refresh("notes");
	assert.equal(t.files.get("notes"), "Use pnpm.");
});

test("legacy: a file that already exists wins over old workspace text", async () => {
	const t = rulesFor({ notes: "From the file." }, { notes: "Old." });
	await t.rules.refresh("notes");
	assert.equal(t.rules.get("notes"), "From the file.");
	assert.deepEqual(t.state.writes, []);
});

test("legacy: loading ignores bad and empty entries", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-legacy-"));
	assert.deepEqual(loadLegacyRules(dir), {});
	writeFileSync(join(dir, "workspace-instructions.json"), JSON.stringify({ notes: "ok", bad: 7, list: [], blank: "  " }));
	assert.deepEqual(loadLegacyRules(dir), { notes: "ok" });
});

// RULES-RESTART: ensure() reads each folder at most once per start; a runner failure is
// reported (false) without marking the folder known, so a later ensure retries.
function countedRules(initial: Record<string, string>, legacy: LegacyRules = {}) {
	const fake = fakeDeps(initial);
	let reads = 0;
	const deps = {
		read: async (folder: string): Promise<AgentsRead> => { reads++; return fake.deps.read(folder); },
		write: fake.deps.write,
	};
	const rules = new FolderRules(deps, legacy, () => {});
	return { fake, rules, reads: () => reads };
}

test("ensure: first ensure refreshes an unknown folder once, later ensures do not re-read", async () => {
	const t = countedRules({ notes: "v1" });
	assert.equal(await t.rules.ensure("notes"), true);
	assert.equal(t.rules.get("notes"), "v1");
	assert.equal(t.reads(), 1);
	assert.equal(await t.rules.ensure("notes"), true);
	assert.equal(t.reads(), 1, "known folder is not re-read");
	assert.equal(await t.rules.ensure("missing"), true, "a missing file is a successful read");
	assert.equal(t.rules.get("missing"), undefined);
	assert.equal(await t.rules.ensure("missing"), true);
	assert.equal(t.reads(), 2, "known-empty folder is not re-read");
});

test("ensure: a folder set since start is known without a read", async () => {
	const t = countedRules({ notes: "v1" });
	t.rules.set("notes", "saved text");
	assert.equal(await t.rules.ensure("notes"), true);
	assert.equal(t.reads(), 0);
	assert.equal(t.rules.get("notes"), "saved text", "the saved text applies at once");
});

test("ensure: a runner failure returns false and the next ensure retries", async () => {
	const t = countedRules({ notes: "v1" });
	t.fake.state.failRead = true;
	assert.equal(await t.rules.ensure("notes"), false);
	assert.equal(t.rules.get("notes"), undefined);
	assert.equal(t.reads(), 1);
	t.fake.state.failRead = false;
	assert.equal(await t.rules.ensure("notes"), true);
	assert.equal(t.rules.get("notes"), "v1");
	assert.equal(t.reads(), 2);
});

test("ensure: after a deleted file clears the rules, ensure stays known without re-reading", async () => {
	const t = countedRules({ notes: "v1" });
	assert.equal(await t.rules.ensure("notes"), true);
	t.fake.files.delete("notes");
	assert.deepEqual(await t.rules.refresh("notes"), { changed: true });
	assert.equal(t.rules.get("notes"), undefined);
	const reads = t.reads();
	assert.equal(await t.rules.ensure("notes"), true);
	assert.equal(t.reads(), reads, "cleared folder is known, not re-read");
});
test("ensure: renaming an unknown folder onto a known name clears the stale target", async () => {
	const t = countedRules({ a: "A rules", b: "B rules" });
	assert.equal(await t.rules.ensure("b"), true);
	assert.equal(t.rules.get("b"), "B rules");
	const aText = t.fake.files.get("a");
	assert.ok(aText);
	t.fake.files.set("b", aText);
	t.fake.files.delete("a");
	t.rules.renameFolder("a", "b");
	assert.equal(t.rules.get("b"), undefined, "stale target rules cleared");
	assert.equal(await t.rules.ensure("b"), true);
	assert.equal(t.rules.get("b"), "A rules", "ensure re-reads the file that moved in");
});

test("ensure: concurrent ensures for one folder share a single read", async () => {
	const t = countedRules({ notes: "v1" });
	const results = await Promise.all([t.rules.ensure("notes"), t.rules.ensure("notes"), t.rules.ensure("notes")]);
	assert.deepEqual(results, [true, true, true]);
	assert.equal(t.reads(), 1, "one read per folder per start even under concurrency");
});


test("apply path: keepInstructions omits instructions from configure while other settings apply", async () => {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	models.setProvider(anthropicProvider());
	const info = modelInfo(models, "claude-haiku-5-5");
	assert.ok(info, "claude-haiku-5-5 in catalogue");
	const s = defaultSettings(info, info.id);
	const changed = { ...s, maxTurns: 999 };
	const captured: Record<string, unknown>[] = [];
	const limits = new Map<number, number>();
	const conversation = { id: 9, configure: async (cfg: Record<string, unknown>) => { captured.push(cfg); } } as unknown as Conversation;
	await applySettings(conversation, models, changed, { instructions: "SHOULD NOT APPLY", cwd: "/work", keepInstructions: true, contextLimits: limits });
	assert.equal(captured.length, 1);
	assert.ok(!("instructions" in captured[0]), "stored instructions kept: no instructions field in configure");
	assert.equal(captured[0].maxTurns, 999, "other settings still apply");
	assert.ok("model" in captured[0], "model still applied");
});

test("server: applyChat ensures folder rules before applying and passes keepInstructions on failure", () => {
	const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
	const start = server.indexOf("async function applyChat");
	const end = server.indexOf("function reaEnabledFor", start);
	assert.ok(start > 0 && end > start, "applyChat slice found");
	const slice = server.slice(start, end);
	assert.match(slice, /folderRules\.ensure\(folder\)/, "applyChat ensures the folder rules");
	assert.match(slice, /!isChild/, "ensure is skipped for subagents");
	assert.match(slice, /keepInstructions/, "keepInstructions passed through on ensure failure");
});

test("step 3: resume runs in server.ts after applyChat(root), not inside openHarness", () => {
	const harnessSrc = readFileSync(new URL("../src/agent/harness.ts", import.meta.url), "utf8");
	assert.ok(!harnessSrc.includes("harness.resume()"), "openHarness must not resume tasks before the real root setup");
	const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
	const applied = server.indexOf("await applyChat(root, root.id);");
	const resumed = server.indexOf("harness.resume()", applied);
	assert.ok(applied > 0 && resumed > applied, "server resumes after applyChat(root)");
	assert.ok(resumed - applied < 600, "resume immediately follows applyChat(root)");
});

test("step 3 hazard: bare no-options applySettings sends only the generic instructions", async () => {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	models.setProvider(anthropicProvider());
	const info = modelInfo(models, "claude-haiku-5-5");
	assert.ok(info, "claude-haiku-5-5 in catalogue");
	const s = defaultSettings(info, info.id);
	const captured: Record<string, unknown>[] = [];
	const conversation = { id: 9, configure: async (cfg: Record<string, unknown>) => { captured.push(cfg); } } as unknown as Conversation;
	await applySettings(conversation, models, s, {});
	assert.equal(captured.length, 1);
	assert.equal(captured[0].instructions, composeInstructions(undefined, undefined) + "\n\n" + SPOKEN_RULE, "no-options apply carries no folder rules, chat text or location");
});


// ---- WebSocket path ----
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "w".repeat(40);
let child: ChildProcess;
let runner: Server;
let cookie = "";
let ws: WebSocket;
let dataDir = "";
const messages: Record<string, any>[] = [];
// One AGENTS.md text per folder on the stub runner; a folder with no entry has no file.
const folderFiles = new Map<string, string>();
const writes: { path: string; text: string }[] = [];
// composeInstructions puts the folder rules, then the chat text, under this heading, after the base rules.
const FOLDER_RULES_TAIL = (rules: string) => new RegExp("Instructions from the person for this chat[^\\n]*:\\n" + rules.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:\n\n[\\s\\S]*)?$");
const legacySeed: LegacyRules = { legacy: "Use pnpm." };

// Runner stub. The folder is the cwd of the exec call (or the directory of the writeFile path).
function runnerHandler(req: IncomingMessage, res: ServerResponse) {
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => {
		const parsed = body ? JSON.parse(body) : {};
		if (req.url === "/v1/call") {
			if (parsed.method === "writeFile") {
				const [path, text] = parsed.args as [string, string];
				writes.push({ path, text });
				const folder = path.replace(/^\/workspace\//, "").replace(/\/AGENTS\.md$/, "");
				folderFiles.set(folder, text);
			}
			res.writeHead(200, { "content-type": "application/json" });
			return void res.end(JSON.stringify({ ok: true, value: null }));
		}
		if (req.url !== "/v1/exec") return void res.writeHead(404).end();
		res.writeHead(200, { "content-type": "application/x-ndjson" });
		const cmd = (parsed.command ?? []) as string[];
		const folder = String(parsed.options?.cwd ?? "").replace(/^\/workspace\/?/, "");
		const text = folderFiles.get(folder);
		if ((cmd[0] === "test" || cmd[0] === "cat") && text !== undefined) {
			if (cmd[0] === "cat") res.write(JSON.stringify({ t: "out", text, info: {} }) + "\n");
			return void res.end(JSON.stringify({ t: "done", result: { ok: true, value: { exitCode: 0 } } }) + "\n");
		}
		const exitCode = cmd[0] === "test" || cmd[0] === "cat" ? 1 : 0;
		res.end(JSON.stringify({ t: "done", result: { ok: true, value: { exitCode } } }) + "\n");
	});
}

before(async () => {
	runner = createServer(runnerHandler);
	await new Promise<void>((r) => runner.listen(0, "127.0.0.1", () => r()));
	const runnerPort = (runner.address() as { port: number }).port;
	dataDir = mkdtempSync(join(tmpdir(), "pdw-rules-server-"));
	writeFileSync(join(dataDir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dataDir, "token"), TOKEN + "\n");
	writeFileSync(join(dataDir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dataDir, "master_key"), "ab".repeat(32) + "\n");
	const data = join(dataDir, "data");
	mkdirSync(data, { recursive: true });
	writeFileSync(join(data, "workspace-instructions.json"), JSON.stringify(legacySeed));
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: data,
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

test("the rules shown in the dialog are the folder's AGENTS.md", async () => {
	folderFiles.set("wsnotes", "Run tests first.");
	try {
		await ask({ type: "new", folder: "wsnotes" }, "open");
		const got = await ask({ type: "workspace-agents-get", folder: "wsnotes" }, "workspace-agents");
		assert.deepEqual({ found: got.found, text: got.text }, { found: true, text: "Run tests first." });
	} finally {
		folderFiles.delete("wsnotes");
	}
});

test("the workspace dialog gets its config and MCP list (workspace-get is answered)", async () => {
	await ask({ type: "new", folder: "wsconfig" }, "open");
	const got = await ask({ type: "workspace-get", folder: "wsconfig" }, "workspace");
	assert.equal(got.folder, "wsconfig");
	assert.equal(got.chats, 1);
	assert.ok(Array.isArray(got.mcp));
	assert.equal("instructions" in got, false);
});

test("saving the rules writes AGENTS.md in the folder and the model sees it on the next chat", async () => {
	await ask({ type: "new", folder: "savedrules" }, "open");
	const saved = await ask({ type: "workspace-agents-save", folder: "savedrules", text: "Use tabs.\n" }, "workspace-agents");
	assert.equal(saved.found, true);
	assert.equal(writes.at(-1)?.path, "/workspace/savedrules/AGENTS.md");
	assert.equal(writes.at(-1)?.text, "Use tabs.\n");
	const next = await ask({ type: "new", folder: "savedrules" }, "open");
	assert.match(next.modelInstructions, FOLDER_RULES_TAIL("Use tabs."));
	assert.ok(next.modelInstructions.includes(KEEP_GOING_PROMPT), "keep-going prompt follows the folder rules by default");
	assert.ok(next.modelInstructions.endsWith(SPOKEN_RULE), "the unconditional spoken rule ends the instructions (V0-3)");
	assert.equal(next.instructions, "");
});

test("a folder with no AGENTS.md gets the autofilled file on a new chat; the dialog shows it", async () => {
	await ask({ type: "new", folder: "barefolder" }, "open");
	const got = await ask({ type: "workspace-agents-get", folder: "barefolder" }, "workspace-agents");
	assert.equal(got.found, true);
	assert.match(got.text, /Your workspace for this chat is \/workspace\/barefolder\./);
});

test("the rules dialog refuses a folder no chat uses (no AGENTS.md is read for it)", async () => {
	const reply = await ask({ type: "workspace-agents-get", folder: "neverused" }, "result");
	assert.match(reply.error, /No chat uses that folder/);
});

test("old workspace text is moved into AGENTS.md the first time the folder is used", async () => {
	const opened = await ask({ type: "new", folder: "legacy" }, "open");
	assert.match(opened.modelInstructions, FOLDER_RULES_TAIL("Use pnpm."));
	assert.ok(opened.modelInstructions.includes(KEEP_GOING_PROMPT), "keep-going prompt follows the folder rules by default");
	assert.ok(opened.modelInstructions.endsWith(SPOKEN_RULE), "the unconditional spoken rule ends the instructions (V0-3)");
	assert.equal(folderFiles.get("legacy"), "Use pnpm.");
	assert.equal(writes.at(-1)?.path, "/workspace/legacy/AGENTS.md");
	const saved = JSON.parse(readFileSync(join(dataDir, "data", "workspace-instructions.json"), "utf8"));
	assert.equal(saved.legacy, undefined, "the old store no longer holds the folder");
});

test("an AGENTS.md past the old 8000-character cap saves and reads back in full (no limit)", async () => {
	const long = "a".repeat(9000);
	const saved = await ask({ type: "workspace-agents-save", folder: "savedrules", text: long }, "workspace-agents");
	assert.equal(saved.found, true);
	assert.equal(saved.text, long);
	assert.equal(writes.at(-1)?.text, long);
	const got = await ask({ type: "workspace-agents-get", folder: "savedrules" }, "workspace-agents");
	assert.equal(got.text, long);
});

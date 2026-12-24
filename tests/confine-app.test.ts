// The app side of confinement: the chat's scope becomes the x-confine header on every runner request, and the
// orchestrator switch is read live (a change applies at the next call). A stub runner records what it receives.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { scopeFor } from "../shared/confine.js";
import { RemoteExecutionEnv } from "../src/lib/remote-env.js";
import type { Context } from "@earendil-works/chord/context";

let server: Server;
let base = "";
const seen: Array<{ url: string; scope: string | undefined; auth: string | undefined }> = [];

before(async () => {
	server = createServer((req: IncomingMessage, res) => {
		seen.push({ url: req.url ?? "", scope: req.headers["x-confine"] as string | undefined, auth: req.headers.authorization });
		res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, value: true }));
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => server.close());

const ctx = {} as Context;

test("scopeFor: a folder is confined by default; a workspace-scope folder is the orchestrator", () => {
	assert.deepEqual(scopeFor("alpha", undefined), { folder: "alpha", orchestrator: false });
	assert.deepEqual(scopeFor("alpha", false), { folder: "alpha", orchestrator: false });
	// Internet is passed to the runner only when the folder turns it on.
	assert.deepEqual(scopeFor("alpha", false, true), { folder: "alpha", orchestrator: false, internet: true });
	assert.deepEqual(scopeFor("alpha", false, false), { folder: "alpha", orchestrator: false });
	assert.deepEqual(scopeFor("alpha", true), { folder: "alpha", orchestrator: true });
	assert.deepEqual(scopeFor("alpha", true, true), { folder: "alpha", orchestrator: true, internet: true });
	// "" (and anything that is not a plain folder name) has no scope; every chat has an effective
	// folder now (its chosen folder, or chat-<id>), so the server never passes "" for a real chat.
	assert.equal(scopeFor("", true), undefined);
	assert.equal(scopeFor("", undefined), undefined);
	assert.equal(scopeFor("../etc", false), undefined);
	assert.equal(scopeFor("a/b", false), undefined);
	assert.equal(scopeFor(undefined as unknown as string, false), undefined);
});

test("scopeFor: a folderless chat's deterministic chat-<id> folder is confined like any folder", () => {
	assert.deepEqual(scopeFor("chat-7", undefined), { folder: "chat-7", orchestrator: false });
	assert.deepEqual(scopeFor("chat-7", false), { folder: "chat-7", orchestrator: false });
	assert.deepEqual(scopeFor("chat-7", false, true), { folder: "chat-7", orchestrator: false, internet: true });
});

test("wiring: server confines by the effective folder, creates its folder on apply, main chat de-emphasised", async () => {
	const { readFile } = await import("node:fs/promises");
	const server = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
	assert.match(server, /scopeFor\(effectiveFolderOf\(id\)/, "scope closure uses the effective folder");
	assert.match(server, /makeFolder\(folder\)/, "applyChat ensures a chat's effective folder exists");
	assert.match(server, /chatFolders\[String\(id\)\] === undefined/, "applyChat records the deterministic folder for a chat with no map entry");
	// F5-2 flip: pruneChatMapsFor (which drops the folder-map entry on delete) moved to src/bootstrap.ts.
	const bootstrap = await readFile(new URL("../src/bootstrap.ts", import.meta.url), "utf8");
	assert.match(bootstrap, /delete chatFolders\[id\]/, "deleting a chat drops only its folder-map entry");
	assert.match(server, /cwd: folderPath\(folder\)/, "chats run in their effective folder");
	const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
	assert.match(app, /groupByFolder\(appState.lastChats, appState.mainChatId, appState.lastChatOrder\)/, "sidebar ordering knows the main chat (and the manual chat order, PLAN CHAT-REORDER)");
	assert.match(app, /" chat-main"/, "main chat row gets the muted class");
	const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
	const css = await readFile(new URL("../public/app.css", import.meta.url), "utf8");
	assert.match(css, /button\.chat\.chat-main/, "muted main-chat CSS");
});

test("every runner request carries the chat's scope as x-confine", async () => {
	seen.length = 0;
	const env = new RemoteExecutionEnv(base, "tok", "/workspace/alpha", () => scopeFor("alpha", false));
	await env.exists("/workspace/alpha/a.txt", ctx);
	assert.equal(seen.length, 1);
	assert.deepEqual(JSON.parse(seen[0].scope!), { folder: "alpha", orchestrator: false });
	assert.equal(seen[0].auth, "Bearer tok");
});

test("the orchestrator switch is read at each call, so a change applies at the next tool call", async () => {
	seen.length = 0;
	let orchestrator = false;
	const env = new RemoteExecutionEnv(base, "tok", "/workspace/alpha", () => scopeFor("alpha", orchestrator));
	await env.exists("/workspace/alpha/a.txt", ctx);
	orchestrator = true;
	await env.exists("/workspace/alpha/a.txt", ctx);
	assert.equal(JSON.parse(seen[0].scope!).orchestrator, false);
	assert.equal(JSON.parse(seen[1].scope!).orchestrator, true);
});

test("a chat with no scope sends no x-confine header (unchanged behaviour)", async () => {
	seen.length = 0;
	const env = new RemoteExecutionEnv(base, "tok", "/workspace");
	await env.exists("/workspace/a.txt", ctx);
	assert.equal(seen[0].scope, undefined);
});

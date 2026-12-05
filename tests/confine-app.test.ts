// The app side of confinement: the chat's scope becomes the x-confine header on every runner request, and the
// orchestrator switch is read live (a change applies at the next call). A stub runner records what it receives.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { scopeFor } from "../src/confine.js";
import { RemoteExecutionEnv } from "../src/tools/remote-env.js";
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

test("scopeFor: a folder is confined by default; the workspace root has no scope", () => {
	assert.deepEqual(scopeFor("alpha", undefined), { folder: "alpha", orchestrator: false });
	assert.deepEqual(scopeFor("alpha", false), { folder: "alpha", orchestrator: false });
	// Internet is passed to the runner only when the folder turns it on.
	assert.deepEqual(scopeFor("alpha", false, true), { folder: "alpha", orchestrator: false, internet: true });
	assert.deepEqual(scopeFor("alpha", false, false), { folder: "alpha", orchestrator: false });
	assert.deepEqual(scopeFor("alpha", true), { folder: "alpha", orchestrator: true });
	assert.equal(scopeFor("", true), undefined, "root chat keeps the workspace-wide behaviour");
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

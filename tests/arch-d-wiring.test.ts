// Arch D2 wiring pin: src/server.ts enables perMessageDeflate on the single
// WebSocketServer with the planned threshold/concurrency/zlib options, and
// deliberately leaves context takeover on (no *NoContextTakeover keys). Source
// pin only — negotiation end to end is proven by the real-server WS suites
// (delete-chat-ws, explicit-stop-ws, folder-delete-ws).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");

test("wiring: WebSocketServer options carry the Arch D2 perMessageDeflate values", () => {
	assert.equal(server.split("perMessageDeflate").length - 1, 1, "perMessageDeflate appears exactly once in src/server.ts");
	const start = server.indexOf("new WebSocketServer({");
	assert.ok(start >= 0, "the WebSocketServer construction is present");
	const end = server.indexOf("verifyClient", start);
	assert.ok(end > start, "the WebSocketServer options block is present");
	const options = server.slice(start, end);
	assert.match(options, /perMessageDeflate\s*:\s*\{/);
	assert.match(options, /\bthreshold\s*:\s*1024\b/);
	assert.match(options, /\bconcurrencyLimit\s*:\s*4\b/);
	assert.match(options, /\bzlibDeflateOptions\s*:\s*\{[^}]*\blevel\s*:\s*3\b/);
	assert.match(options, /\bzlibDeflateOptions\s*:\s*\{[^}]*\bmemLevel\s*:\s*8\b/);
});

test("wiring: context takeover stays on (NoContextTakeover keys omitted)", () => {
	assert.ok(!/serverNoContextTakeover|clientNoContextTakeover/.test(server), "no *NoContextTakeover key in src/server.ts");
});

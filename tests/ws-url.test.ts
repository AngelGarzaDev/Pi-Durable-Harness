// Socket address for the page (public/ws-url.js): https pages must use wss:// behind a TLS proxy.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error browser module, plain JS
import { wsUrl } from "../public/ws-url.js";

test("an http page uses ws://", () => {
	assert.equal(wsUrl({ protocol: "http:", host: "127.0.0.1:8787" }), "ws://127.0.0.1:8787/ws");
});

test("an https page uses wss:// on the same host (nginx proxy manager case)", () => {
	assert.equal(wsUrl({ protocol: "https:", host: "prod2.example.com" }), "wss://prod2.example.com/ws");
});

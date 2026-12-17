// Arch A view measurements: pure collector units (src/ws/view-metrics.ts) plus source
// pins for the server wiring (build timing at both view sites, single-stringify
// send, per-minute log) and the browser debug toggle (render timing, pdw.debug).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ViewMetrics } from "../src/ws/view-metrics.ts";

const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const stateJs = readFileSync(new URL("../public/state.js", import.meta.url), "utf8"); // PR7-3: renderMetrics decl moved to state.js
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("empty snapshot has no rows", () => {
	assert.deepEqual(new ViewMetrics().snapshotAndReset(60), []);
});

test("recordBuild/recordSent aggregation math, viewsPerSec and last entries", () => {
	const metrics = new ViewMetrics();
	metrics.recordBuild("chat-a", 2, 10);
	metrics.recordBuild("chat-a", 6, 14);
	metrics.recordSent("chat-a", 100, 1);
	metrics.recordSent("chat-a", 300, 3);
	const rows = metrics.snapshotAndReset(8);
	assert.deepEqual(rows, [
		{
			chatId: "chat-a",
			views: 2,
			viewsPerSec: 0.25,
			avgBytes: 200,
			maxBytes: 300,
			avgBuildMs: 4,
			maxBuildMs: 6,
			avgStringifyMs: 2,
			entries: 14,
		},
	]);
});

test("per-chat isolation: each chat aggregates only its own samples", () => {
	const metrics = new ViewMetrics();
	metrics.recordBuild("chat-a", 2, 10);
	metrics.recordBuild("chat-b", 10, 3);
	metrics.recordSent("chat-a", 100, 1);
	metrics.recordSent("chat-b", 50, 0.5);
	metrics.recordBuild("chat-a", 4, 12);
	const rows = metrics.snapshotAndReset(10);
	assert.deepEqual(rows, [
		{ chatId: "chat-a", views: 2, viewsPerSec: 0.2, avgBytes: 100, maxBytes: 100, avgBuildMs: 3, maxBuildMs: 4, avgStringifyMs: 1, entries: 12 },
		{ chatId: "chat-b", views: 1, viewsPerSec: 0.1, avgBytes: 50, maxBytes: 50, avgBuildMs: 10, maxBuildMs: 10, avgStringifyMs: 0.5, entries: 3 },
	]);
});

test("viewsPerSec is views divided by the window", () => {
	const metrics = new ViewMetrics();
	for (let i = 0; i < 5; i++) metrics.recordBuild("chat-a", 1, i);
	assert.equal(metrics.snapshotAndReset(20)[0]?.viewsPerSec, 0.25);
});

test("last recorded entries wins", () => {
	const metrics = new ViewMetrics();
	metrics.recordBuild("chat-a", 1, 200);
	metrics.recordBuild("chat-a", 1, 7);
	assert.equal(metrics.snapshotAndReset(60)[0]?.entries, 7);
});

test("reset clears everything, including sent-only chats; builds without sends average zero", () => {
	const metrics = new ViewMetrics();
	metrics.recordBuild("chat-a", 2, 10);
	metrics.recordSent("chat-a", 100, 1);
	metrics.recordSent("ghost", 999, 9);
	const first = metrics.snapshotAndReset(60);
	assert.deepEqual(first.map((row) => row.chatId), ["chat-a"], "rows only for chats with builds");
	assert.deepEqual(metrics.snapshotAndReset(60), [], "a second snapshot is empty");
	metrics.recordBuild("chat-a", 10, 1);
	metrics.recordBuild("ghost", 2, 5);
	const rows = metrics.snapshotAndReset(60);
	assert.deepEqual(rows, [
		{ chatId: "chat-a", views: 1, viewsPerSec: 1 / 60, avgBytes: 0, maxBytes: 0, avgBuildMs: 10, maxBuildMs: 10, avgStringifyMs: 0, entries: 1 },
		{ chatId: "ghost", views: 1, viewsPerSec: 1 / 60, avgBytes: 0, maxBytes: 0, avgBuildMs: 2, maxBuildMs: 2, avgStringifyMs: 0, entries: 5 },
	]);
});

test("wiring: server times both view builds and records sent bytes in the send helper", () => {
	assert.equal(server.split("viewMetrics.recordBuild(").length - 1, 2, "recordBuild at both view-send sites");
	// Arch C3b flip: the streaming fan-out records sent bytes once per update in the registry
	// deliver adapter, in addition to the per-socket send helper used for the initial build.
	// Arch E-followup2 flip (same-strength): the fan-out recordSent calls moved with deliver into
	// src/ws/view-fanout.ts; server.ts keeps the adapter forward plus the initial-build helper (2).
	assert.equal(server.split("viewMetrics.recordSent(").length - 1, 2, "recordSent in the fanout adapter forward and the initial-build send helper (Arch E-followup2)");
	const fanout = readFileSync(new URL("../src/ws/view-fanout.ts", import.meta.url), "utf8");
	assert.equal(fanout.split("deps.recordSent?.(").length - 1, 2, "fan-out records sent bytes once per update plus once per full-fallback send (Arch E2, moved to the factory)");
	// Arch E-followup2 reviewer LOW-2: the factory recordBuild call is pinned too, so deleting
	// it cannot silently stop streaming-build metrics (the server count above is adapter + openChat).
	assert.equal(fanout.split("deps.recordBuild?.(").length - 1, 1, "fan-out records each build once (Arch E-followup2)");
	assert.ok(fanout.includes("Buffer.byteLength(text)"), "sent bytes are the byte length of the stringified text (factory deliver)");
	assert.ok(fanout.includes("Buffer.byteLength(fullText)"), "full-fallback sent bytes are the byte length of the full text (factory deliver)");
	assert.ok(server.includes("recordSent: (chatId, bytes, stringifyMs) => viewMetrics.recordSent(chatId, bytes, stringifyMs)"), "server forwards factory recordSent into viewMetrics");
	assert.ok(server.includes("const text = JSON.stringify(payload);"), "the send helper stringifies once into a local");
	assert.ok(server.includes("socket.send(text);"), "the send helper sends that local");
});

test("wiring: server logs one view-metrics line per chat per minute, then resets", () => {
	assert.ok(server.includes("view-metrics chat="), "the log line prefix");
	assert.ok(server.includes("viewsPerSec="), "views per second in the log line");
	assert.ok(server.includes("bytesAvg="), "average bytes in the log line");
	assert.ok(server.includes("buildMsAvg="), "average build ms in the log line");
	assert.ok(server.includes("stringifyMsAvg="), "average stringify ms in the log line");
	assert.ok(server.includes("snapshotAndReset(60)"), "the interval snapshots (and resets) a 60s window");
	assert.ok(server.includes("}, 60_000).unref();"), "the logging interval is unref'd");
});

test("wiring: browser render() call is untouched and timed under the pdw.debug toggle", () => {
	// Arch E2 flip (same-strength): the pinned statement is now the renderViewEntries call over patch-store entries (renderViewEntries itself times render(entries, conversationId)).
	assert.ok(app.includes("renderViewEntries(applied.entries, msg.conversationId, applied.versions);"), "the pinned render-via-helper statement is byte-identical");
	assert.equal(app.split("render(entries, conversationId, versions);").length - 1, 1, "renderViewEntries holds the single inner render call (Arch E2 strengthening)");
	assert.ok(stateJs.includes("const renderMetrics = { count: 0, sum: 0, max: 0, lastEntries: 0 };"), "render aggregates in module vars (state.js)");
	assert.ok(app.includes('localStorage.getItem("pdw.debug") === "1"'), "debug state is read from pdw.debug at startup");
	assert.ok(app.includes('localStorage.setItem("pdw.debug", debugMetricsBox.checked ? "1" : "0");'), "the toggle persists pdw.debug");
	assert.ok(app.includes("render avg "), "the readout text reports the render average");
});

test("wiring: About panel carries the debug checkbox and readout beside the version", () => {
	assert.ok(html.includes('id="debugmetrics"'), "the debug checkbox");
	assert.ok(html.includes('id="debugmetricsout"'), "the debug readout");
	assert.ok(html.indexOf('id="appversion"') < html.indexOf('id="debugmetrics"'), "the debug row sits beside the version");
	assert.match(html, /id="debugmetricsout"[^>]*hidden/, "the readout starts hidden");
});

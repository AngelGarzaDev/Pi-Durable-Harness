// TurnClient (V0-4): the Smart Turn service contract from the app side. A real local HTTP server
// stands in for services/turn, so the wire format (POST raw PCM16 to /v1/turn) is exercised for
// real; timeout/bad-answer paths use injected fetch fakes. Nothing contacts a network beyond
// 127.0.0.1 on an OS-assigned port.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { TurnClient, TURN_TIMEOUT_MS, TURN_MAX_AUDIO_BYTES } from "../src/integrations/turn.ts";

function fakeServer(handler: (req: IncomingMessage, body: Buffer) => { status?: number; body: Buffer | string }) {
	const seen: { url: string; method: string; type: string; body: Buffer }[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			const body = Buffer.concat(chunks);
			seen.push({ url: req.url ?? "", method: req.method ?? "", type: req.headers["content-type"] ?? "", body });
			const out = handler(req, body);
			res.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
			res.end(out.body);
		});
	});
	return new Promise<{ base: string; seen: typeof seen; close: () => Promise<void> }>((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as { port: number };
			resolve({ base: "http://127.0.0.1:" + port, seen, close: () => new Promise((r) => server.close(() => r())) });
		});
	});
}

const pcm = Buffer.alloc(32000, 7); // 1 s of 16 kHz PCM16

test("default timeout is 300ms (card) and the audio window cap is 8s of PCM16", () => {
	assert.equal(TURN_TIMEOUT_MS, 300);
	assert.equal(TURN_MAX_AUDIO_BYTES, 256000);
});

test("empty base URL: service is off, check answers done-fallback without any fetch", async () => {
	let calls = 0;
	const fetchImpl = (async () => { calls++; throw new Error("must not be called"); }) as typeof fetch;
	const client = new TurnClient({ baseUrl: "", fetchImpl });
	assert.equal(client.available, false);
	assert.deepEqual(await client.check(pcm), { done: true, probability: null, source: "fallback" });
	assert.equal(await client.isDone(pcm), true);
	assert.equal(calls, 0);
});

test("empty audio answers done-fallback without any fetch", async () => {
	let calls = 0;
	const fetchImpl = (async () => { calls++; throw new Error("must not be called"); }) as typeof fetch;
	const client = new TurnClient({ baseUrl: "http://turn.invalid", fetchImpl });
	assert.deepEqual(await client.check(Buffer.alloc(0)), { done: true, probability: null, source: "fallback" });
	assert.equal(calls, 0);
});

test("service says not done: raw PCM16 POSTed to /v1/turn, answer passed through", async () => {
	const srv = await fakeServer(() => ({ body: JSON.stringify({ done: false, probability: 0.13 }) }));
	try {
		const client = new TurnClient({ baseUrl: srv.base + "/" }); // trailing slash tolerated
		assert.equal(client.available, true);
		assert.deepEqual(await client.check(pcm), { done: false, probability: 0.13, source: "service" });
		assert.equal(await client.isDone(pcm), false);
		assert.equal(srv.seen.length, 2);
		for (const hit of srv.seen) {
			assert.equal(hit.url, "/v1/turn");
			assert.equal(hit.method, "POST");
			assert.equal(hit.type, "application/octet-stream");
			assert.deepEqual(hit.body, pcm);
		}
	} finally {
		await srv.close();
	}
});

test("service says done: probability at the top of the range passes through", async () => {
	const srv = await fakeServer(() => ({ body: JSON.stringify({ done: true, probability: 0.87 }) }));
	try {
		const client = new TurnClient({ baseUrl: srv.base });
		assert.deepEqual(await client.check(pcm), { done: true, probability: 0.87, source: "service" });
	} finally {
		await srv.close();
	}
});

test("input longer than 8s is cut to its last 8s before sending", async () => {
	const srv = await fakeServer(() => ({ body: JSON.stringify({ done: false, probability: 0.5 }) }));
	try {
		const long = Buffer.alloc(TURN_MAX_AUDIO_BYTES + 64000);
		for (let i = 0; i < long.length; i++) long[i] = i % 251;
		const client = new TurnClient({ baseUrl: srv.base });
		await client.check(long);
		assert.equal(srv.seen.length, 1);
		assert.equal(srv.seen[0].body.length, TURN_MAX_AUDIO_BYTES);
		assert.deepEqual(srv.seen[0].body, long.subarray(long.length - TURN_MAX_AUDIO_BYTES));
	} finally {
		await srv.close();
	}
});

test("non-2xx from the service answers done-fallback", async () => {
	const srv = await fakeServer(() => ({ status: 500, body: JSON.stringify({ error: "boom" }) }));
	try {
		const client = new TurnClient({ baseUrl: srv.base });
		assert.deepEqual(await client.check(pcm), { done: true, probability: null, source: "fallback" });
	} finally {
		await srv.close();
	}
});

test("bad answers answer done-fallback (bad JSON, wrong types, probability out of range)", async () => {
	const badBodies = [
		"not json",
		JSON.stringify([1, 2, 3]),
		JSON.stringify(null),
		JSON.stringify({ done: "yes", probability: 0.9 }),
		JSON.stringify({ done: true }),
		JSON.stringify({ probability: 0.9 }),
		JSON.stringify({ done: true, probability: 1.4 }),
		JSON.stringify({ done: false, probability: -0.1 }),
		JSON.stringify({ done: true, probability: "high" }),
		JSON.stringify({ done: true, probability: 0.1 }), // contradicts done = probability > 0.5
		JSON.stringify({ done: false, probability: 0.9 }),
	];
	for (const body of badBodies) {
		const fetchImpl = (async () => new Response(body, { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
		const client = new TurnClient({ baseUrl: "http://turn.invalid", fetchImpl });
		assert.deepEqual(await client.check(pcm), { done: true, probability: null, source: "fallback" }, "body: " + body);
	}
});

test("a fetch that rejects (unreachable service) answers done-fallback", async () => {
	const fetchImpl = (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch;
	const client = new TurnClient({ baseUrl: "http://turn.invalid", fetchImpl });
	assert.deepEqual(await client.check(pcm), { done: true, probability: null, source: "fallback" });
});

test("timeout answers done-fallback promptly instead of waiting for the service", async () => {
	const fetchImpl = ((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
		init?.signal?.addEventListener("abort", () => {
			const e = new Error("timed out");
			e.name = "TimeoutError";
			reject(e);
		});
	})) as typeof fetch;
	const client = new TurnClient({ baseUrl: "http://turn.invalid", timeoutMs: 25, fetchImpl });
	const started = Date.now();
	assert.deepEqual(await client.check(pcm), { done: true, probability: null, source: "fallback" });
	assert.ok(Date.now() - started < 1000, "fallback must not wait for the slow service");
});

test("fallback results are independent objects (mutating one cannot corrupt the next)", async () => {
	const client = new TurnClient({ baseUrl: "" });
	const first = await client.check(pcm);
	first.done = false;
	first.probability = 0.01;
	assert.deepEqual(await client.check(pcm), { done: true, probability: null, source: "fallback" });
});

test("a fetchImpl resolving undefined, and an undefined baseUrl, still answer done-fallback", async () => {
	const fetchImpl = (async () => undefined) as unknown as typeof fetch;
	const client = new TurnClient({ baseUrl: "http://turn.invalid", fetchImpl });
	assert.deepEqual(await client.check(pcm), { done: true, probability: null, source: "fallback" });
	const off = new TurnClient({ baseUrl: undefined as unknown as string });
	assert.equal(off.available, false);
	assert.deepEqual(await off.check(pcm), { done: true, probability: null, source: "fallback" });
});

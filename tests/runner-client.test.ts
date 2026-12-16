import assert from "node:assert/strict";
import { test } from "node:test";
import { RunnerClient } from "../src/lib/runner-client.js";

type Captured = { url: string; init: RequestInit & { duplex?: string } };

function fakeFetch(response: () => Response) {
	const calls: Captured[] = [];
	const impl = (async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init: (init ?? {}) as Captured["init"] });
		return response();
	}) as typeof fetch;
	return { calls, impl };
}

function headersOf(call: Captured): Record<string, string> {
	return call.init.headers as Record<string, string>;
}

test("runner client: bearer + json content-type on a string body, url joined", async () => {
	const { calls, impl } = fakeFetch(() => new Response("ok"));
	const client = new RunnerClient({ baseUrl: "http://runner:7000", token: "tok", fetchImpl: impl });
	const res = await client.request("/v1/call", { method: "POST", body: JSON.stringify({ a: 1 }) });
	assert.equal(res.ok, true);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, "http://runner:7000/v1/call");
	assert.equal(calls[0].init.method, "POST");
	assert.deepEqual(headersOf(calls[0]), { authorization: "Bearer tok", "content-type": "application/json" });
});

test("runner client: no auto content-type for a non-string body; caller headers preserved", async () => {
	const { calls, impl } = fakeFetch(() => new Response("ok"));
	const client = new RunnerClient({ baseUrl: "http://runner:7000/", token: "tok", fetchImpl: impl });
	const stream = new ReadableStream({ start() {} });
	await client.request("/v1/upload", {
		method: "POST",
		body: stream,
		duplex: "half",
		headers: { "content-type": "application/octet-stream", "x-upload-path": "a.txt", "x-confine": "{}" },
	});
	assert.equal(calls[0].url, "http://runner:7000/v1/upload", "trailing slash on base joins single-slash");
	const headers = headersOf(calls[0]);
	assert.equal(headers["content-type"], "application/octet-stream");
	assert.equal(headers["x-upload-path"], "a.txt");
	assert.equal(headers["x-confine"], "{}");
	assert.equal(headers.authorization, "Bearer tok");
	assert.equal(calls[0].init.body, stream, "stream body passes through untouched");
	assert.equal(calls[0].init.duplex, "half", "duplex passes through untouched");
});

test("runner client: caller content-type wins over the json default; signal identity passes through", async () => {
	const { calls, impl } = fakeFetch(() => new Response("ok"));
	const client = new RunnerClient({ baseUrl: "http://r", token: "tok", fetchImpl: impl });
	const signal = AbortSignal.timeout(1000);
	await client.request("/v1/call", { body: "{}", headers: { "Content-Type": "text/plain" }, signal });
	assert.equal(headersOf(calls[0])["Content-Type"], "text/plain");
	assert.equal(headersOf(calls[0])["content-type"], undefined, "no duplicate lowercase content-type added");
	assert.equal(calls[0].init.signal, signal);
});

test("runner client: a !ok Response resolves untouched (no ok-check in transport)", async () => {
	const { impl } = fakeFetch(() => new Response("nope", { status: 409 }));
	const client = new RunnerClient({ baseUrl: "http://r", token: "tok", fetchImpl: impl });
	const res = await client.request("/v1/stage/commit", { method: "POST", body: "{}" });
	assert.equal(res.ok, false);
	assert.equal(res.status, 409);
	assert.equal(await res.text(), "nope");
});

test("runner client: a network reject propagates as the same error", async () => {
	const err = new Error("ECONNREFUSED");
	const impl = (async () => { throw err; }) as typeof fetch;
	const client = new RunnerClient({ baseUrl: "http://r", token: "tok", fetchImpl: impl });
	await assert.rejects(client.request("/v1/call", { body: "{}" }), (e: unknown) => e === err);
});

test("runner client: default fetchImpl is the global fetch", async () => {
	const { calls, impl } = fakeFetch(() => new Response("ok"));
	const real = globalThis.fetch;
	globalThis.fetch = impl;
	try {
		const client = new RunnerClient({ baseUrl: "http://r", token: "tok" });
		await client.request("/v1/call", { body: "{}" });
		assert.equal(calls.length, 1);
		assert.equal(headersOf(calls[0]).authorization, "Bearer tok");
	} finally {
		globalThis.fetch = real;
	}
});

test("runner client: caller-supplied authorization is replaced by the client credential", async () => {
	const { calls, impl } = fakeFetch(() => new Response("ok"));
	const client = new RunnerClient({ baseUrl: "http://r", token: "tok", fetchImpl: impl });
	await client.request("/v1/call", { body: "{}", headers: { Authorization: "Bearer stale" } });
	const headers = headersOf(calls[0]);
	assert.deepEqual(Object.keys(headers).filter((k) => k.toLowerCase() === "authorization"), ["authorization"]);
	assert.equal(headers.authorization, "Bearer tok");
});

test("runner client: Headers-instance caller headers survive normalization", async () => {
	const { calls, impl } = fakeFetch(() => new Response("ok"));
	const client = new RunnerClient({ baseUrl: "http://r", token: "tok", fetchImpl: impl });
	await client.request("/v1/call", { body: "{}", headers: new Headers({ "x-confine": "{\"a\":1}" }) });
	const headers = headersOf(calls[0]);
	assert.equal(headers["x-confine"], "{\"a\":1}");
	assert.equal(headers.authorization, "Bearer tok");
	assert.equal(headers["content-type"], "application/json");
});

test("runner client: [name, value][] caller headers survive normalization", async () => {
	const { calls, impl } = fakeFetch(() => new Response("ok"));
	const client = new RunnerClient({ baseUrl: "http://r", token: "tok", fetchImpl: impl });
	await client.request("/v1/call", { body: "{}", headers: [["x-upload-path", "a.txt"]] });
	const headers = headersOf(calls[0]);
	assert.equal(headers["x-upload-path"], "a.txt");
	assert.equal(headers.authorization, "Bearer tok");
});

test("runner client: Uint8Array body gets no auto content-type and passes through untouched", async () => {
	const { calls, impl } = fakeFetch(() => new Response("ok"));
	const client = new RunnerClient({ baseUrl: "http://r", token: "tok", fetchImpl: impl });
	const bytes = new Uint8Array([1, 2, 3]);
	await client.request("/v1/call", { body: bytes });
	assert.equal(headersOf(calls[0])["content-type"], undefined);
	assert.equal(calls[0].init.body, bytes);
});

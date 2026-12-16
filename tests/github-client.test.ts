import assert from "node:assert/strict";
import { test } from "node:test";
import { GithubClient } from "../src/git/github-client.js";

type Captured = { url: string; init: RequestInit };

function fakeFetch(response: () => Response) {
	const calls: Captured[] = [];
	const impl = (async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init: init ?? {} });
		return response();
	}) as typeof fetch;
	return { calls, impl };
}

function headersOf(call: Captured): Record<string, string> {
	return call.init.headers as Record<string, string>;
}

test("github client: auth/accept/user-agent headers, default api.github.com base, redirect error", async () => {
	const { calls, impl } = fakeFetch(() => new Response("{}"));
	const client = new GithubClient({ getToken: () => "tok", fetchImpl: impl });
	await client.request("/repos/o/r/issues");
	assert.equal(calls[0].url, "https://api.github.com/repos/o/r/issues");
	assert.deepEqual(headersOf(calls[0]), {
		authorization: "Bearer tok",
		accept: "application/vnd.github+json",
		"user-agent": "pi-durable-web",
	});
	assert.equal(calls[0].init.redirect, "error");
	assert.equal(calls[0].init.method, undefined, "no method invented for a bare request (fetch defaults to GET)");
});

test("github client: content-type json only when a body is present", async () => {
	const { calls, impl } = fakeFetch(() => new Response("{}"));
	const client = new GithubClient({ getToken: () => "tok", fetchImpl: impl });
	await client.request("/repos/o/r/issues", { method: "POST", body: JSON.stringify({ title: "x" }) });
	assert.equal(headersOf(calls[0])["content-type"], "application/json");
	await client.request("/repos/o/r/issues");
	assert.equal(headersOf(calls[1])["content-type"], undefined);
});

test("github client: redirect is forced to error even when the caller asks to follow", async () => {
	const { calls, impl } = fakeFetch(() => new Response("{}"));
	const client = new GithubClient({ getToken: () => "tok", fetchImpl: impl });
	await client.request("/repos/o/r", { redirect: "follow" });
	assert.equal(calls[0].init.redirect, "error");
});

test("github client: getToken is consulted per request (rotation visible without reconstruction)", async () => {
	const { calls, impl } = fakeFetch(() => new Response("{}"));
	const tokens = ["first", "second"];
	let reads = 0;
	const client = new GithubClient({ getToken: () => tokens[Math.min(reads++, tokens.length - 1)]!, fetchImpl: impl });
	await client.request("/repos/o/r");
	await client.request("/repos/o/r");
	assert.equal(headersOf(calls[0]).authorization, "Bearer first");
	assert.equal(headersOf(calls[1]).authorization, "Bearer second");
	assert.equal(reads, 2);
});

test("github client: baseUrl override joins with a single slash", async () => {
	const { calls, impl } = fakeFetch(() => new Response("{}"));
	const client = new GithubClient({ getToken: () => "tok", fetchImpl: impl, baseUrl: "https://example.test/api/" });
	await client.request("/repos/o/r");
	assert.equal(calls[0].url, "https://example.test/api/repos/o/r");
});

test("github client: caller accept/user-agent win over defaults; caller authorization replaced", async () => {
	const { calls, impl } = fakeFetch(() => new Response("{}"));
	const client = new GithubClient({ getToken: () => "tok", fetchImpl: impl });
	await client.request("/x", { headers: { accept: "application/custom", "user-agent": "other", Authorization: "Bearer stale" } });
	const headers = headersOf(calls[0]);
	assert.equal(headers.accept, "application/custom");
	assert.equal(headers["user-agent"], "other");
	assert.deepEqual(Object.keys(headers).filter((k) => k.toLowerCase() === "authorization"), ["authorization"]);
	assert.equal(headers.authorization, "Bearer tok");
});

test("github client: a !ok Response resolves untouched (no ok-check in transport)", async () => {
	const { impl } = fakeFetch(() => new Response("nope", { status: 404 }));
	const client = new GithubClient({ getToken: () => "tok", fetchImpl: impl });
	const res = await client.request("/repos/o/r/issues/9");
	assert.equal(res.ok, false);
	assert.equal(res.status, 404);
	assert.equal(await res.text(), "nope");
});

test("github client: a network reject propagates as the same error", async () => {
	const err = new Error("ECONNRESET");
	const impl = (async () => { throw err; }) as typeof fetch;
	const client = new GithubClient({ getToken: () => "tok", fetchImpl: impl });
	await assert.rejects(client.request("/repos/o/r"), (e: unknown) => e === err);
});

test("github client: default fetchImpl is the global fetch", async () => {
	const { calls, impl } = fakeFetch(() => new Response("{}"));
	const real = globalThis.fetch;
	globalThis.fetch = impl;
	try {
		const client = new GithubClient({ getToken: () => "tok" });
		await client.request("/repos/o/r");
		assert.equal(calls.length, 1);
		assert.equal(headersOf(calls[0]).authorization, "Bearer tok");
	} finally {
		globalThis.fetch = real;
	}
});

test("github client: Headers-instance caller headers survive normalization", async () => {
	const { calls, impl } = fakeFetch(() => new Response("{}"));
	const client = new GithubClient({ getToken: () => "tok", fetchImpl: impl });
	await client.request("/x", { headers: new Headers({ "x-custom": "1" }) });
	const headers = headersOf(calls[0]);
	assert.equal(headers["x-custom"], "1");
	assert.equal(headers.authorization, "Bearer tok");
	assert.equal(headers.accept, "application/vnd.github+json");
});

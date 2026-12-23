// Arch F PR3-5: the promise-based WS requester in public/ws-request.js, exercised
// with a fake transport (captured frames) and injected ids. No browser needed:
// the transport and id generator are injected by design.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWsRequester, REQUEST_TIMEOUT_MS } from "../public/ws-request.js";

function fakeTransport() {
	const sent: string[] = [];
	let seq = 0;
	const requester = createWsRequester(
		(data) => sent.push(data),
		() => "id-" + ++seq,
	);
	return { sent, requester };
}

test("ws-request: request stamps the injected id and resolves with the stamped reply", async () => {
	const { sent, requester } = fakeTransport();
	const pending = requester.request({ type: "settings.set", modelId: "m1" });
	assert.equal(requester.pendingCount(), 1, "one request in flight after send");
	assert.equal(sent.length, 1, "one frame sent");
	assert.deepEqual(JSON.parse(sent[0]), { type: "settings.set", modelId: "m1", requestId: "id-1" }, "frame carries the stamped requestId");
	assert.equal(requester.settle({ type: "result", ok: true, requestId: "id-1" }), true, "settle reports the match");
	assert.deepEqual(await pending, { type: "result", ok: true, requestId: "id-1" }, "promise resolves with the reply");
	assert.equal(requester.pendingCount(), 0, "pending drained after settle");
});

test("ws-request: a caller-supplied requestId is respected; invalid ones fall back to the injected id", async () => {
	const { sent, requester } = fakeTransport();
	const mine = requester.request({ type: "chat.earlier", requestId: "mine-1" });
	assert.equal(JSON.parse(sent[0]).requestId, "mine-1", "caller-supplied id stamps the frame");
	assert.equal(requester.settle({ type: "view-earlier", requestId: "mine-1" }), true, "caller-supplied id settles");
	assert.deepEqual(await mine, { type: "view-earlier", requestId: "mine-1" });
	const empty = requester.request({ type: "chat.earlier", requestId: "" });
	assert.equal(JSON.parse(sent[1]).requestId, "id-1", "empty caller id falls back to the injected id");
	requester.settle({ type: "view-earlier", requestId: "id-1" });
	await empty;
	const numeric = requester.request({ type: "chat.earlier", requestId: 42 });
	assert.equal(JSON.parse(sent[2]).requestId, "id-2", "non-string caller id falls back to the injected id");
	requester.settle({ type: "view-earlier", requestId: "id-2" });
	await numeric;
	const tooLong = requester.request({ type: "chat.earlier", requestId: "x".repeat(129) });
	assert.equal(JSON.parse(sent[3]).requestId, "id-3", "over-long caller id falls back to the injected id");
	requester.settle({ type: "view-earlier", requestId: "id-3" });
	await tooLong;
});

test("ws-request: ids are per-request and out-of-order settles resolve/reject the right promises", async () => {
	const { sent, requester } = fakeTransport();
	const first = requester.request({ type: "settings.set" });
	const second = requester.request({ type: "mcp.list" });
	assert.equal(JSON.parse(sent[0]).requestId, "id-1");
	assert.equal(JSON.parse(sent[1]).requestId, "id-2");
	assert.equal(requester.settle({ type: "result", ok: true, requestId: "id-2" }), true, "second settles first");
	assert.deepEqual(await second, { type: "result", ok: true, requestId: "id-2" });
	assert.equal(requester.pendingCount(), 1, "first still in flight");
	assert.equal(requester.settle({ type: "result", ok: false, requestId: "id-1" }), true, "failed result settles the entry (MED-2)");
	await assert.rejects(first, /Request failed\./, "ok:false result without error rejects with the default message");
	assert.equal(requester.pendingCount(), 0, "no entries left after both settles");
});

test("ws-request: settle ignores malformed and unknown ids without settling", async () => {
	const { requester } = fakeTransport();
	const pending = requester.request({ type: "portal.status" });
	assert.equal(requester.settle({}), false, "no requestId settles nothing");
	assert.equal(requester.settle({ requestId: 42 }), false, "numeric requestId settles nothing");
	assert.equal(requester.settle({ requestId: "id-99" }), false, "unknown id settles nothing");
	assert.equal(requester.pendingCount(), 1, "the real request is still pending");
	assert.equal(requester.settle({ type: "portal", requestId: "id-1" }), true);
	assert.deepEqual(await pending, { type: "portal", requestId: "id-1" });
});

test("ws-request: a request with no stamped reply rejects after the timeout", async () => {
	const sent: string[] = [];
	let seq = 0;
	const requester = createWsRequester((data) => sent.push(data), () => "id-" + ++seq, 40);
	const pending = requester.request({ type: "settings.set" });
	await assert.rejects(pending, /No reply to "settings\.set" within/, "timeout rejects naming the message type");
	assert.equal(requester.pendingCount(), 0, "timed-out entry is dropped");
	assert.equal(requester.settle({ type: "result", ok: true, requestId: "id-1" }), false, "a late reply settles nothing after timeout");
	assert.equal(requester.consumeLate("id-1"), true, "the late reply is consumed once so app.js does not route/toast it again");
	assert.equal(requester.consumeLate("id-1"), false, "the tombstone is one-shot");
	assert.equal(requester.consumeLate(42), false, "a non-string id consumes nothing");
});

test("ws-request: rejectAll rejects every pending request (socket close)", async () => {
	const { requester } = fakeTransport();
	const first = requester.request({ type: "settings.set" });
	const second = requester.request({ type: "secrets.set", name: "x", value: "y" });
	const firstRejected = assert.rejects(first, /Connection closed\./);
	const secondRejected = assert.rejects(second, /Connection closed\./);
	requester.rejectAll(new Error("Connection closed."));
	await firstRejected;
	await secondRejected;
	assert.equal(requester.pendingCount(), 0, "pending drained after rejectAll");
});

test("ws-request: a throwing transport rejects the request and leaves nothing pending", async () => {
	let seq = 0;
	const requester = createWsRequester(
		() => {
			throw new Error("socket gone");
		},
		() => "id-" + ++seq,
	);
	await assert.rejects(requester.request({ type: "mcp.list" }), /socket gone/, "transport error rejects the promise");
	assert.equal(requester.pendingCount(), 0, "failed send leaves no pending entry");
});

test("ws-request: the default timeout is 30s (PR3-5 ruling Q7)", async () => {
	assert.equal(REQUEST_TIMEOUT_MS, 30000, "REQUEST_TIMEOUT_MS is 30 seconds");
	const { requester } = fakeTransport();
	const pending = requester.request({ type: "audio.url" });
	assert.equal(requester.settle({ type: "settings", requestId: "id-1" }), true, "default-timeout requester settles normally");
	assert.deepEqual(await pending, { type: "settings", requestId: "id-1" });
});

test("ws-request: settle rejects on a failed result reply and drains the entry (MED-2)", async () => {
	const { requester } = fakeTransport();
	const pending = requester.request({ type: "settings.set" });
	assert.equal(requester.settle({ type: "result", ok: false, error: "Settings must be numbers.", requestId: "id-1" }), true, "failed result settles the entry");
	await assert.rejects(pending, /Settings must be numbers\./, "ok:false result rejects the promise");
	assert.equal(requester.pendingCount(), 0, "entry drained after failure settle");
});

test("ws-request: server-failure rejections are tagged serverReported; transport failures are not", async () => {
	const { requester } = fakeTransport();
	const pending = requester.request({ type: "settings.set" });
	requester.settle({ type: "result", ok: false, error: "nope", requestId: "id-1" });
	await assert.rejects(pending, (err: unknown) => {
		assert.equal((err as { serverReported?: unknown }).serverReported, true, "ok:false rejection carries serverReported");
		return true;
	});
	const timed = createWsRequester(() => {}, () => "t-1", 5);
	await assert.rejects(timed.request({ type: "settings.set" }), (err: unknown) => {
		assert.equal((err as { serverReported?: unknown }).serverReported, undefined, "timeout rejection is untagged");
		assert.match((err as Error).message, /No reply to "settings\.set" within/);
		return true;
	});
	const closed = createWsRequester(() => {}, () => "c-1");
	const closing = closed.request({ type: "settings.set" });
	closed.rejectAll(new Error("Connection closed."));
	await assert.rejects(closing, (err: unknown) => {
		assert.equal((err as { serverReported?: unknown }).serverReported, undefined, "socket-close rejection is untagged");
		return true;
	});
});

test("ws-request: ok:false with an empty error is untagged so panel catches surface it", async () => {
	const { requester } = fakeTransport();
	const pending = requester.request({ type: "settings.set" });
	requester.settle({ type: "result", ok: false, error: "", requestId: "id-1" });
	await assert.rejects(pending, (err: unknown) => {
		assert.equal((err as { serverReported?: unknown }).serverReported, undefined, "an empty server error was never toasted by the global handler, so it must not be tagged reported");
		assert.match((err as Error).message, /Request failed\./);
		return true;
	});
});

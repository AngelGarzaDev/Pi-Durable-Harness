// Arch F PR2-2: the routed chat-core handlers in src/ws/handlers-chat.ts exercised with fake
// ctx/session objects (no server boot). Fakes cast `as unknown as AppContext` /
// `as unknown as WsSession`, per the tests/bootstrap.test.ts:74 fake-ctx precedent; only the
// fields each handler body actually touches are stubbed, and the stubs record call order/args.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AppContext } from "../src/app-context.ts";
import { handleAbort, handleQueuedSteerNow } from "../src/ws/handlers-chat.ts";
import type { WsSession } from "../src/ws/session.ts";
import type { ServerMessage } from "../shared/protocol.ts";

test("ws-router abort: the explicit-stop marker is set BEFORE active.abort() runs", async () => {
	const order: string[] = [];
	const ctx = {
		explicitStops: {
			set: (id: string | number) => order.push(`set:${id}`),
			clear: (id: string | number) => order.push(`clear:${id}`),
			isStopped: () => false,
		},
	} as unknown as AppContext;
	const socket = {
		active: {
			id: 7,
			abort: async () => {
				order.push("abort");
			},
		},
		send: () => order.push("send"),
	} as unknown as WsSession;
	await handleAbort(ctx, socket, { type: "abort" });
	assert.deepEqual(order, ["set:7", "abort"], "marker set first, then the abort call");
});

test("ws-router queued-steer-now: a settled/aborted-elsewhere withdrawal does not resubmit", async () => {
	const sent: ServerMessage[] = [];
	let submitCalls = 0;
	const abortArgs: unknown[][] = [];
	const ctx = {
		harness: {
			abortSubmission: async (...args: unknown[]) => {
				abortArgs.push(args);
				return "settled";
			},
		},
		explicitStops: { clear: () => assert.fail("settled withdrawal must not clear the marker") },
		watchTurnLimit: () => assert.fail("settled withdrawal must not reach watchTurnLimit"),
	} as unknown as AppContext;
	const socket = {
		active: {
			id: 7,
			submit: async () => {
				submitCalls++;
			},
		},
		currentDocs: () => ({ "pi.inbox": { items: [{ id: 5, mode: "steer", content: "full" }] } }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleQueuedSteerNow(ctx, socket, { type: "queued-steer-now", id: 5 });
	assert.equal(abortArgs.length, 1, "the withdrawal was attempted exactly once");
	assert.equal(abortArgs[0][0], 5, "scoped to the queued submission id from msg");
	assert.equal(abortArgs[0][2], 7, "scoped to the chat open on this socket");
	assert.equal(submitCalls, 0, "settled means it already landed: no resubmit (no double delivery)");
	assert.deepEqual(sent, [], "a settled withdrawal is a quiet no-op: nothing sent");
});

test("ws-router queued-steer-now: a throwing resubmit sends restoreText with the full server-side text", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {
		harness: {
			abortSubmission: async () => "aborted",
		},
		explicitStops: { clear: () => assert.fail("a failed resubmit must not clear the marker") },
		watchTurnLimit: () => assert.fail("watchTurnLimit is not reached when submit throws"),
	} as unknown as AppContext;
	const socket = {
		active: {
			id: 7,
			submit: async () => {
				throw new Error("busy");
			},
		},
		currentDocs: () => ({ "pi.inbox": { items: [{ id: 5, mode: "steer", content: "full" }] } }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleQueuedSteerNow(ctx, socket, { type: "queued-steer-now", id: 5 });
	assert.deepEqual(sent, [
		{
			type: "error",
			message: "Steer now could not be sent — your message has been restored in the composer below.",
			restoreText: "full",
		},
	], "the catch sends the full server-side text back as restoreText for the composer");
});

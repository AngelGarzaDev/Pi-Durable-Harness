// T1 unit fixtures: TurnTranscriber (src/voice/transcriber.ts) and
// TurnEndController (src/voice/turn.ts) with fake transcribe/check/timers.
// No network, no real clocks except zero-ms flushes.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	PARTIAL_INTERVAL_BYTES,
	TURN_MAX_BYTES,
	TurnTranscriber,
	wavWrapPcm16,
} from "../src/voice/transcriber.ts";
import { TurnEndController, type TurnEndReason } from "../src/voice/turn.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeSharedChatStateBackend } from "../src/chats/chat-state-shared.ts";
import { handleQueuedDeliverNow, makeSpokenSubmitter } from "../src/ws/handlers-chat.ts";
import type { AppContext } from "../src/app-context.ts";

const flush = async (): Promise<void> => {
	await new Promise((r) => setTimeout(r, 0));
	await new Promise((r) => setTimeout(r, 0));
};

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

test("wavWrapPcm16 writes a 44-byte PCM16 mono header at 16 kHz", () => {
	const pcm = Buffer.from([1, 2, 3, 4]);
	const wav = wavWrapPcm16(pcm);
	assert.equal(wav.length, 48);
	assert.equal(wav.subarray(0, 4).toString("ascii"), "RIFF");
	assert.equal(wav.readUInt32LE(4), 40, "chunk size = 36 + data");
	assert.equal(wav.subarray(8, 12).toString("ascii"), "WAVE");
	assert.equal(wav.subarray(12, 16).toString("ascii"), "fmt ");
	assert.equal(wav.readUInt32LE(16), 16, "fmt chunk size");
	assert.equal(wav.readUInt16LE(20), 1, "PCM");
	assert.equal(wav.readUInt16LE(22), 1, "mono");
	assert.equal(wav.readUInt32LE(24), 16000, "sample rate");
	assert.equal(wav.readUInt32LE(28), 32000, "byte rate");
	assert.equal(wav.readUInt16LE(32), 2, "block align");
	assert.equal(wav.readUInt16LE(34), 16, "bits per sample");
	assert.equal(wav.subarray(36, 40).toString("ascii"), "data");
	assert.equal(wav.readUInt32LE(40), 4, "data size");
	assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4], "payload rides after the header");
});

test("transcriber appends under the cap, then reports newly-capped exactly once", async () => {
	const tr = new TurnTranscriber({ transcribe: async () => "x" });
	assert.equal(tr.append(Buffer.alloc(1000)), false, "below the cap is not newly capped");
	assert.equal(tr.bufferedBytes, 1000);
	assert.equal(tr.atCap, false);
	assert.equal(tr.append(Buffer.alloc(TURN_MAX_BYTES - 1000)), true, "reaching 60 s caps");
	assert.equal(tr.atCap, true);
	assert.equal(tr.bufferedBytes, TURN_MAX_BYTES);
	assert.equal(tr.append(Buffer.alloc(4)), false, "already capped: no second true");
	assert.equal(tr.bufferedBytes, TURN_MAX_BYTES);
	tr.dispose();
});

test("transcriber ticks a partial every 2 s of new audio, one in flight at most", async () => {
	const calls: { wavBytes: number; d: ReturnType<typeof deferred<string>> }[] = [];
	const partials: [string, number][] = [];
	const tr = new TurnTranscriber({
		transcribe: (wav) => {
			const d = deferred<string>();
			calls.push({ wavBytes: wav.length, d });
			return d.promise;
		},
		onPartial: (text, covered) => partials.push([text, covered]),
	});
	tr.append(Buffer.alloc(PARTIAL_INTERVAL_BYTES));
	assert.equal(calls.length, 1, "first 2 s of audio fires a partial request");
	assert.equal(calls[0].wavBytes, PARTIAL_INTERVAL_BYTES + 44, "the partial wraps the snapshot as WAV");
	tr.append(Buffer.alloc(PARTIAL_INTERVAL_BYTES));
	assert.equal(calls.length, 1, "no second request while one is in flight");
	calls[0].d.resolve("  hello  ");
	await flush();
	assert.deepEqual(partials, [["hello", PARTIAL_INTERVAL_BYTES]], "partial text is trimmed and reports covered bytes");
	tr.append(Buffer.alloc(PARTIAL_INTERVAL_BYTES));
	assert.equal(calls.length, 2, "the next 2 s of audio ticks again after the first lands");
	tr.dispose();
});

test("transcriber finish reuses a partial that covered all buffered audio", async () => {
	let calls = 0;
	const tr = new TurnTranscriber({
		transcribe: async () => {
			calls++;
			return "hello there";
		},
	});
	tr.append(Buffer.alloc(PARTIAL_INTERVAL_BYTES));
	await flush(); // let the tick partial land
	assert.equal(calls, 1);
	assert.equal(await tr.finish(), "hello there");
	assert.equal(calls, 1, "no final transcribe when the partial covered everything");
	assert.equal(await tr.finish(), "hello there", "finish is idempotent");
	assert.equal(calls, 1);
});

test("transcriber finish transcribes once more when audio grew past the partial", async () => {
	let calls = 0;
	const tr = new TurnTranscriber({
		transcribe: async () => {
			calls++;
			return calls === 1 ? "early guess" : "final text";
		},
	});
	tr.append(Buffer.alloc(PARTIAL_INTERVAL_BYTES));
	await flush();
	tr.append(Buffer.alloc(1000)); // past the partial, below the next tick
	assert.equal(await tr.finish(), "final text");
	assert.equal(calls, 2, "exactly one final transcribe");
});

test("transcriber finish awaits an in-flight partial that covers everything", async () => {
	const d = deferred<string>();
	let calls = 0;
	const tr = new TurnTranscriber({
		transcribe: () => {
			calls++;
			return d.promise;
		},
	});
	tr.append(Buffer.alloc(PARTIAL_INTERVAL_BYTES));
	const finishing = tr.finish();
	d.resolve("from partial");
	assert.equal(await finishing, "from partial");
	assert.equal(calls, 1, "the in-flight partial is reused, not duplicated");
});

test("transcriber dispose aborts the in-flight partial request", async () => {
	let seenSignal: AbortSignal | undefined;
	const tr = new TurnTranscriber({
		transcribe: (_wav, signal) => {
			seenSignal = signal;
			return new Promise<string>(() => {});
		},
	});
	tr.append(Buffer.alloc(PARTIAL_INTERVAL_BYTES));
	assert.ok(seenSignal, "partial request received a signal");
	assert.equal(seenSignal.aborted, false);
	tr.dispose();
	assert.equal(seenSignal.aborted, true, "dispose aborts the in-flight request");
	assert.equal(tr.append(Buffer.alloc(10)), false, "disposed transcriber accepts nothing");
});

type FakeTimer = { id: number; cb: () => void; ms: number; cleared: boolean };

function makeController(check: (pcm: Buffer) => Promise<{ done: boolean }>, fallbackMs = 3000) {
	let nowMs = 1000;
	const timers: FakeTimer[] = [];
	const closed: TurnEndReason[] = [];
	let seq = 0;
	const ctl = new TurnEndController({
		check,
		fallbackMs,
		onClose: (reason) => closed.push(reason),
		setTimeoutFn: ((cb: () => void, ms: number) => {
			const id = ++seq;
			timers.push({ id, cb, ms, cleared: false });
			return id;
		}) as never,
		clearTimeoutFn: ((id: number) => {
			const t = timers.find((x) => x.id === id);
			if (t) t.cleared = true;
		}) as never,
		nowFn: () => nowMs,
	});
	return {
		ctl,
		timers,
		closed,
		setNow: (v: number) => {
			nowMs = v;
		},
		advance: (ms: number) => {
			nowMs += ms;
		},
	};
}

test("controller: done closes the turn at once on silence", async () => {
	const { ctl, closed, timers } = makeController(async () => ({ done: true }));
	await ctl.handleSilence(Buffer.alloc(256000));
	assert.deepEqual(closed, ["silence"]);
	assert.equal(ctl.closed, true);
	assert.equal(timers.length, 0, "no fallback timer for a done result");
});

test("controller: not done arms the remainder of the total-quiet budget, then closes on fire", async () => {
	const h = makeController(async () => {
		h.advance(1000); // the check itself took 1 s
		return { done: false };
	});
	await h.ctl.handleSilence(Buffer.alloc(256000));
	assert.deepEqual(h.closed, []);
	assert.equal(h.timers.length, 1, "one fallback timer armed");
	assert.equal(h.timers[0].ms, 2000, "remainder = 3000 total quiet - 1000 already spent");
	h.timers[0].cb();
	assert.deepEqual(h.closed, ["silence"], "timer fire closes anyway");
});

test("controller: new frames cancel the armed fallback timer", async () => {
	const h = makeController(async () => ({ done: false }));
	await h.ctl.handleSilence(Buffer.alloc(256000));
	assert.equal(h.timers.length, 1);
	h.ctl.noteFrames();
	assert.equal(h.timers[0].cleared, true, "noteFrames clears the pending timer");
	assert.deepEqual(h.closed, [], "turn stays open after frames resume");
});

test("controller: a check that throws is treated as done", async () => {
	const { ctl, closed } = makeController(async () => {
		throw new Error("turn service exploded synchronously");
	});
	await ctl.handleSilence(Buffer.alloc(256000));
	assert.deepEqual(closed, ["silence"]);
});

test("controller: elapsed past the budget closes without arming a timer", async () => {
	const h = makeController(async () => {
		h.advance(3000);
		return { done: false };
	});
	await h.ctl.handleSilence(Buffer.alloc(256000));
	assert.deepEqual(h.closed, ["silence"]);
	assert.equal(h.timers.length, 0);
});

test("controller: manual/cap close at once and close is idempotent", async () => {
	let checks = 0;
	const { ctl, closed } = makeController(async () => {
		checks++;
		return { done: true };
	});
	ctl.closeNow("manual");
	ctl.closeNow("cap");
	assert.deepEqual(closed, ["manual"], "only the first close lands");
	await ctl.handleSilence(Buffer.alloc(10));
	assert.equal(checks, 0, "silence after close never reaches the turn service");
	assert.deepEqual(closed, ["manual"]);
});

test("controller: dispose clears the timer and never closes", async () => {
	const h = makeController(async () => ({ done: false }));
	await h.ctl.handleSilence(Buffer.alloc(256000));
	assert.equal(h.timers.length, 1);
	h.ctl.dispose();
	assert.equal(h.timers[0].cleared, true);
	assert.deepEqual(h.closed, []);
	h.ctl.closeNow("cap");
	assert.deepEqual(h.closed, [], "dispose wins over later closeNow");
});

test("transcriber: tail() returns exactly the last maxBytes", () => {
	const tr = new TurnTranscriber({ transcribe: async () => "" });
	assert.equal(tr.append(Buffer.from("0123456789")), false);
	assert.deepEqual(tr.tail(4), Buffer.from("6789"));
	assert.deepEqual(tr.tail(100), Buffer.from("0123456789"), "tail larger than the buffer is the whole buffer");
	tr.dispose();
});

test("transcriber: dispose aborts the in-flight partial and its late result never surfaces", async () => {
	const d = deferred<string>();
	let seenSignal: AbortSignal | undefined;
	const seen: string[] = [];
	const tr = new TurnTranscriber({
		transcribe: async (_wav, signal) => {
			seenSignal = signal;
			return await d.promise;
		},
		onPartial: (text) => seen.push(text),
	});
	tr.append(Buffer.alloc(PARTIAL_INTERVAL_BYTES, 1));
	assert.equal(seenSignal?.aborted, false, "partial request in flight");
	tr.dispose();
	assert.equal(seenSignal?.aborted, true, "dispose aborts the in-flight partial");
	d.resolve("late text");
	await flush();
	assert.deepEqual(seen, [], "a late partial result after dispose is discarded, never emitted");
});

test("controller: frames arriving during the silence check cancel that verdict", async () => {
	const d = deferred<{ done: boolean }>();
	const h = makeController(() => d.promise);
	const pending = h.ctl.handleSilence(Buffer.alloc(256000));
	h.ctl.noteFrames();
	d.resolve({ done: false });
	await pending;
	assert.equal(h.timers.length, 0, "no fallback timer armed from a stale verdict");
	assert.deepEqual(h.closed, [], "turn stays open — the client is still speaking");
});

test("makeSpokenSubmitter: submits spoken+steer through the real chat.submit path; null/unknown chats are no-ops", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-spoken-submitter-"));
	const submitted: unknown[] = [];
	const conv = {
		id: 7,
		submit: async (payload: unknown) => {
			submitted.push(payload);
			return 1;
		},
	};
	let conversationCalls = 0;
	try {
		const ctx = {
			config: { dataDir: dir },
			folderRules: { refresh: async () => ({ changed: false }) },
			explicitStops: { clear: () => {} },
			watchTurnLimit: () => {},
			titles: {} as Record<string, string>,
		} as unknown as AppContext;
		const submitSpoken = makeSpokenSubmitter(ctx, {
			folderOf: () => "",
			applyChat: async () => {},
			stampActivity: () => {},
			chatList: async () => ({ type: "chats" }),
			conversation: async (chatId) => {
				conversationCalls++;
				return chatId === 7 ? (conv as never) : undefined;
			},
		});
		await submitSpoken(null, "ignored");
		await submitSpoken(999, "ignored");
		assert.equal(conversationCalls, 1, "a null chat short-circuits before any conversation lookup");
		assert.deepEqual(submitted, [], "null/unknown chats submit nothing");
		await submitSpoken(7, "hello turn");
		assert.equal(submitted.length, 1, "exactly one conversation submit");
		const payload = submitted[0] as { type: string; content: string; whenBusy: string };
		assert.equal(payload.type, "input");
		assert.equal(payload.content, "[Voice]\nhello turn", "spoken marker prepended by the real chat.submit handling");
		assert.equal(payload.whenBusy, "steer", "voice turns always steer a busy run");
	} finally {
		closeSharedChatStateBackend(dir);
		rmSync(dir, { recursive: true, force: true });
	}
});

// Deliver-now gate (BUG-E2): a parked reporter (no queued report text yet) must be
// releasable by clearing the stop marker; nothing-held stays a no-op that keeps it.
function deliverFake(tx: unknown, docs: unknown) {
	const cleared: unknown[] = [];
	const submits: unknown[] = [];
	const ctx = {
		explicitStops: { isStopped: () => true, clear: (id: unknown) => { cleared.push(id); } },
		watchTurnLimit: () => {},
	} as never;
	const active = {
		id: 7,
		commit: async (change: (t: unknown) => Promise<boolean>) => change(tx),
		submit: async (msg: unknown) => { submits.push(msg); return 1; },
	};
	const socket = { active, currentDocs: () => docs } as never;
	return { ctx, socket, cleared, submits };
}
const txParked = { scanTasks: async () => ({ items: [{ state: { status: "sleeping", checkpoint: { phase: "report" } } }], next: undefined }) };
const txEmpty = { scanTasks: async () => ({ items: [], next: undefined }) };

test("deliver-now with only a parked reporter: clears the marker, sends no continue (the reporter polls free within 1s)", async () => {
	const f = deliverFake(txParked, undefined);
	await handleQueuedDeliverNow(f.ctx, f.socket, { type: "chat.queued-deliver-now" } as never);
	assert.deepEqual(f.cleared, [7], "the stop marker is cleared so the parked report can land");
	assert.deepEqual(f.submits, [], "no continue submit while only the reporter is parked");
});

test("deliver-now with nothing held: marker kept, nothing sent (the nothing-held no-op pin)", async () => {
	const f = deliverFake(txEmpty, undefined);
	await handleQueuedDeliverNow(f.ctx, f.socket, { type: "chat.queued-deliver-now" } as never);
	assert.deepEqual(f.cleared, [], "the marker stays: Deliver now was a no-op");
	assert.deepEqual(f.submits, []);
});

test("deliver-now with a queued report: clears the marker and submits continue (pre-existing path)", async () => {
	const reportText = "[Background subagent researcher finished] Run run-t1.\n\nANSWER";
	const docs = { "pi.inbox": { items: [{ id: 21, mode: "followUp", content: reportText }] } };
	const f = deliverFake(txEmpty, docs);
	await handleQueuedDeliverNow(f.ctx, f.socket, { type: "chat.queued-deliver-now" } as never);
	assert.deepEqual(f.cleared, [7]);
	assert.deepEqual(f.submits, [{ type: "continue" }], "a queued report still resumes the run with continue");
});

test("deliver-now with both a queued report and a parked reporter: clears and submits continue once", async () => {
	const reportText = "[Background subagent researcher finished] Run run-t2.\n\nANSWER2";
	const docs = { "pi.inbox": { items: [{ id: 22, mode: "followUp", content: reportText }] } };
	const f = deliverFake(txParked, docs);
	await handleQueuedDeliverNow(f.ctx, f.socket, { type: "chat.queued-deliver-now" } as never);
	assert.deepEqual(f.cleared, [7], "the marker is cleared exactly once when both are held");
	assert.deepEqual(f.submits, [{ type: "continue" }], "exactly one continue; the parked reporter then polls free into the run");
});

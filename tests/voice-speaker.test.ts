// VoiceSpeaker + conversationReplySource (PLAN S1a): first phrase is synthesized and
// sent before the reply finishes, timeline samples accumulate, status lines fill tool
// gaps (≥5 wordings, never repeated in a row), abort is silent, watch source extracts
// generation text and tracks running tools. Fakes only; no sockets, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	DEFAULT_STATUS_LINES,
	VoiceSpeaker,
	conversationReplySource,
	type ReplyWatchConv,
	type ReplyWatchHandle,
} from "../src/voice/speaker.ts";
import type { VoiceServerMessage } from "../shared/protocol.ts";

function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function until(fn: () => boolean, what: string, ms = 4000): Promise<void> {
	const start = Date.now();
	while (!fn()) {
		if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 5));
	}
}

// Fake TTS: records phrase order; PCM is 2 bytes per character of the phrase text
// (so samples == text length), delivered in two uneven chunks.
function fakeSpeaker(now?: () => number) {
	const synthCalls: string[] = [];
	const frames: Array<{ turnId: number; bytes: number }> = [];
	const sent: VoiceServerMessage[] = [];
	const joined: number[] = [];
	const speaker = new VoiceSpeaker({
		now,
		speakStream: async (text, onPcm) => {
			synthCalls.push(text);
			const pcm = new Uint8Array(text.length * 2);
			for (let i = 0; i < pcm.length; i++) pcm[i] = text.charCodeAt(i >> 1) & 0xff;
			onPcm(pcm.subarray(0, 3));
			onPcm(pcm.subarray(3));
			return { samples: text.length };
		},
		sendPcm: (turnId, pcm) => {
			frames.push({ turnId, bytes: pcm.length });
			joined.push(pcm.length);
		},
		sendText: (msg) => sent.push(msg),
	});
	return { speaker, synthCalls, frames, sent, joined };
}

test("speaker: first phrase goes out before the reply finishes; timeline accumulates", async () => {
	const gate = deferred<void>();
	async function* snaps(): AsyncGenerator<string> {
		yield "One two three four five, six seven";
		await gate.promise;
		yield "One two three four five, six seven eight nine.";
	}
	const { speaker, synthCalls, frames, sent } = fakeSpeaker();
	const done = speaker.speakTurn({
		turnId: 9,
		chatId: 42,
		snapshots: snaps(),
		finalText: () => "One two three four five, six seven eight nine.",
	});
	await until(() => synthCalls.length === 1, "first phrase synthesized");
	assert.equal(synthCalls[0], "One two three four five,");
	assert.deepEqual(sent.map((m) => m.type), ["reply.start"]);
	gate.resolve();
	const res = await done;
	assert.equal(res.aborted, false);
	assert.deepEqual(sent.map((m) => m.type), ["reply.start", "reply.end"]);
	assert.deepEqual(synthCalls, ["One two three four five,", "six seven eight nine."]);
	const firstLen = "One two three four five,".length;
	const secondLen = "six seven eight nine.".length;
	assert.deepEqual(res.timeline, [
		{ text: "One two three four five,", startSample: 0, endSample: firstLen },
		{ text: "six seven eight nine.", startSample: firstLen, endSample: firstLen + secondLen },
	]);
	assert.equal(res.samples, firstLen + secondLen);
	assert.ok(frames.every((f) => f.turnId === 9 && f.bytes <= 960));
});

test("speaker: a tool running over 2s gets one status line per stretch, never repeated", async () => {
	const gate = deferred<void>();
	async function* snaps(): AsyncGenerator<string> {
		yield "Hello there this is";
		await gate.promise;
		yield "Hello there this is a complete sentence now.";
	}
	let fakeNow = 100000;
	let since: number | null = fakeNow;
	const { speaker, synthCalls } = fakeSpeaker(() => fakeNow);
	assert.ok(DEFAULT_STATUS_LINES.length >= 5);
	const done = speaker.speakTurn({
		turnId: 3,
		chatId: null,
		snapshots: snaps(),
		finalText: () => "Hello there this is a complete sentence now.",
		toolRunningSince: () => since,
	});
	fakeNow += 3000;
	await until(() => synthCalls.some((t) => DEFAULT_STATUS_LINES.includes(t)), "first status line");
	const first = synthCalls.find((t) => DEFAULT_STATUS_LINES.includes(t));
	// Same tool stretch: no second status line even as time passes.
	fakeNow += 10000;
	await new Promise((r) => setTimeout(r, 250));
	assert.equal(synthCalls.filter((t) => DEFAULT_STATUS_LINES.includes(t)).length, 1);
	// A new tool stretch: a status line again, but not the same wording twice in a row.
	since = fakeNow;
	fakeNow += 3000;
	await until(() => synthCalls.filter((t) => DEFAULT_STATUS_LINES.includes(t)).length === 2, "second status line");
	const statuses = synthCalls.filter((t) => DEFAULT_STATUS_LINES.includes(t));
	assert.notEqual(statuses[1], first);
	gate.resolve();
	const res = await done;
	assert.equal(res.aborted, false);
	assert.ok(res.timeline.some((e) => e.text === first));
});

test("speaker: abort mid-turn resolves aborted, sends no reply.end", async () => {
	const gate = deferred<void>();
	async function* snaps(): AsyncGenerator<string> {
		yield "One two three four five,";
		await gate.promise;
		yield "unreached tail here now.";
	}
	const { speaker, sent } = fakeSpeaker();
	const ac = new AbortController();
	const done = speaker.speakTurn({
		turnId: 5,
		chatId: 7,
		snapshots: snaps(),
		finalText: () => "",
		signal: ac.signal,
	});
	await new Promise((r) => setTimeout(r, 50));
	ac.abort();
	const res = await Promise.race([done, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("speakTurn hung after abort")), 3000))]);
	assert.equal(res.aborted, true);
	assert.deepEqual(sent.map((m) => m.type), ["reply.start"]);
});

test("speaker: empty authoritative final text keeps the watched tail", async () => {
	async function* snaps(): AsyncGenerator<string> {
		yield "One two three four five, six seven eight.";
	}
	const { speaker, synthCalls } = fakeSpeaker();
	const res = await speaker.speakTurn({ turnId: 1, chatId: null, snapshots: snaps(), finalText: () => "" });
	assert.deepEqual(synthCalls, ["One two three four five,", "six seven eight."]);
	assert.equal(res.aborted, false);
});

test("reply source: extracts generation text from the pi.live doc, ends when the run ends, tracks tools", async () => {
	let fakeNow = 5000;
	let emit: ((v: unknown) => void) | undefined;
	let stopped = false;
	const handle: ReplyWatchHandle = {
		value: undefined,
		start(cb) {
			emit = (v) => cb({ kind: "value", value: v });
		},
		stop() {
			stopped = true;
		},
	};
	const conv: ReplyWatchConv = { watch: async () => handle };
	const source = conversationReplySource(conv, { now: () => fakeNow });
	// The real watch shape: a ConversationView whose pi.live doc carries the live state.
	const view = (live: unknown) => ({ entries: [], docs: { "pi.live": live } });
	const it = source.snapshots[Symbol.asyncIterator]();
	await until(() => emit !== undefined, "watch started");
	const first = it.next();
	emit!(view({
		run: {},
		generation: { message: { content: [{ type: "thinking", text: "secret" }, { type: "text", text: "Hello " }, { type: "text", text: "world" }] } },
		tools: [{ name: "bash", status: "running" }],
	}));
	const r1 = await first;
	assert.deepEqual(r1, { done: false, value: "Hello world" });
	assert.equal(source.toolRunningSince(), 5000);
	fakeNow = 9000;
	emit!(view({ run: {}, generation: { message: { content: [{ type: "text", text: "Hello world again" }] } }, tools: [{ name: "bash", status: "done" }] }));
	const r2 = await it.next();
	assert.deepEqual(r2, { done: false, value: "Hello world again" });
	assert.equal(source.toolRunningSince(), null);
	const last = it.next();
	emit!(view({ run: null, generation: null, tools: [] }));
	const r3 = await last;
	assert.equal(r3.done, true);
	await until(() => stopped, "watch stopped on natural end");
	await it.return?.();
	assert.equal(stopped, true);
});

test("speaker: a TTS failure rejects (not silent abort) and sends no reply.end", async () => {
	async function* snaps(): AsyncGenerator<string> {
		yield "One two three four five six.";
	}
	const sent: VoiceServerMessage[] = [];
	const speaker = new VoiceSpeaker({
		speakStream: async () => { throw new Error("TTSBOOM"); },
		sendPcm: () => {},
		sendText: (msg) => sent.push(msg),
	});
	await assert.rejects(
		speaker.speakTurn({ turnId: 6, chatId: 7, snapshots: snaps(), finalText: () => "One two three four five six." }),
		/TTSBOOM/,
	);
	assert.deepEqual(sent.map((m) => m.type), ["reply.start"]);
});

test("speaker: an already-aborted signal returns silently with no reply.start", async () => {
	async function* snaps(): AsyncGenerator<string> {
		yield "One two three four five six.";
	}
	const { speaker, synthCalls, sent } = fakeSpeaker();
	const ac = new AbortController();
	ac.abort();
	const res = await speaker.speakTurn({ turnId: 6, chatId: 7, snapshots: snaps(), finalText: () => "", signal: ac.signal });
	assert.deepEqual(res, { timeline: [], samples: 0, aborted: true });
	assert.deepEqual(synthCalls, []);
	assert.deepEqual(sent, []);
});

// Arch E-followup2: server wiring tests for view patches, driving the extracted
// createViewPatchFanout seam (src/ws/view-fanout.ts) in-process with fake sockets —
// no live server, no model turn. The four cases pin the E2 wiring behaviors that
// previously had no coverage: baseline-mismatch full fallback, resync repair,
// failed-call reset, and commit-after-stringify on stringify throw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createViewPatchFanout, type ViewFanoutMaps } from "../src/ws/view-fanout.ts";
import type { ViewMessage } from "../shared/protocol.ts";

interface FakeEntry {
	id: number;
	kind: string;
	data: { text: string };
}

interface FakeValue {
	entries: FakeEntry[];
	live?: unknown;
}

class FakeSocket {
	readonly OPEN = 1;
	readyState = 1;
	throws = false;
	sent: string[] = [];
	send(data: string): void {
		if (this.throws) throw new Error("socket gone");
		this.sent.push(data);
	}
	last(): any {
		return JSON.parse(this.sent[this.sent.length - 1]!);
	}
}

function entry(id: number): FakeEntry {
	return { id, kind: "pi.user", data: { text: `m${id}` } };
}

function makeFanout() {
	const maps: ViewFanoutMaps<FakeValue> = {
		states: new Map(),
		baselines: new WeakMap(),
		lastValue: new Map(),
		lastFull: new Map(),
		stash: new Map(),
		stringifyMs: new Map(),
	};
	const sockets = new Map<string, Set<FakeSocket>>();
	const builds: { chatId: string; ms: number; entries: number }[] = [];
	const sents: { chatId: string; bytes: number; stringifyMs: number }[] = [];
	const fanout = createViewPatchFanout<FakeValue, FakeSocket>({
		maps,
		buildFull: (chatId, value) =>
			({
				type: "view",
				conversationId: chatId,
				seq: 0,
				view: { entries: value.entries, before: null },
				notice: null,
				working: false,
				workingDetail: null,
				questions: [],
				queued: [],
				pushes: [],
				subagents: [],
				delegateCounts: {},
				stats: null,
				live: value.live ?? null,
			}) as unknown as ViewMessage,
		socketsFor: (chatId) => sockets.get(chatId) ?? [],
		recordBuild: (chatId, ms, entries) => builds.push({ chatId, ms, entries }),
		recordSent: (chatId, bytes, stringifyMs) => sents.push({ chatId, bytes, stringifyMs }),
	});
	const join = (chatId: string, socket: FakeSocket): void => {
		let set = sockets.get(chatId);
		if (set === undefined) {
			set = new Set();
			sockets.set(chatId, set);
		}
		set.add(socket);
	};
	const flush = (chatId: string, entries: FakeEntry[]): string => {
		const text = fanout.buildText(chatId, { entries });
		fanout.deliver(chatId, text);
		return text;
	};
	return { fanout, maps, join, flush, builds, sents };
}

test("baseline mismatch: stale socket gets the full view, matched socket gets the identical patch", () => {
	const { fanout, maps, join, flush, builds, sents } = makeFanout();
	const a = new FakeSocket();
	const b = new FakeSocket();
	join("c1", a);
	join("c1", b);
	flush("c1", [entry(1)]);
	assert.equal(a.last().type, "view");
	assert.equal(b.last().type, "view");
	// B never applied seq 1 (its send threw): its baseline is stale.
	maps.baselines.set(b, 0);
	const text = fanout.buildText("c1", { entries: [entry(1), entry(2)] });
	fanout.deliver("c1", text);
	assert.equal(JSON.parse(text).type, "view-patch");
	assert.equal(a.sent[a.sent.length - 1], text, "matched socket receives the identical patch text");
	const bLast = b.last();
	assert.equal(bLast.type, "view", "stale socket falls back to the full view built for this flush");
	assert.equal(bLast.seq, 2);
	assert.equal(bLast.view.entries.length, 2);
	assert.equal(maps.baselines.get(a), 2);
	assert.equal(maps.baselines.get(b), 2);
	// Metrics (reviewer LOW-1): one build record per flush with its entry count, and
	// recordSent once per deliver for the whole text plus once for the fallback full (ms 0).
	assert.equal(builds.length, 2);
	assert.deepEqual(builds.map((b) => b.entries), [1, 2]);
	assert.equal(sents.length, 3);
	assert.equal(sents[0]?.bytes, Buffer.byteLength(a.sent[0]!));
	assert.equal(sents[2]?.stringifyMs, 0);
	assert.equal(sents[2]?.bytes, Buffer.byteLength(b.sent[b.sent.length - 1]!));
});

test("resync snapshot repairs a corrupted baseline so the next flush patches again", () => {
	const { fanout, maps, join, flush } = makeFanout();
	const a = new FakeSocket();
	join("c1", a);
	flush("c1", [entry(1)]);
	flush("c1", [entry(1), entry(2)]);
	assert.equal(a.last().type, "view-patch");
	maps.baselines.set(a, 99); // corrupted baseline
	const snapshot = fanout.resyncSnapshot("c1");
	assert.ok(snapshot !== null);
	assert.equal(snapshot.payload.seq, 2);
	assert.equal(snapshot.value?.entries.length, 2);
	// The server resync wrapper sends the snapshot and re-bases the socket on its seq.
	a.send(JSON.stringify(snapshot.payload));
	fanout.setBaseline(a, snapshot.payload.seq);
	flush("c1", [entry(1), entry(2), entry(3)]);
	assert.equal(a.last().type, "view-patch", "repaired baseline receives patches again, not fulls");
	assert.equal(a.last().seq, 3);
	assert.equal(a.last().baseSeq, 2);
});

test("failed-call reset: dropBaseline makes the next flush a full view at seq 1", () => {
	const { fanout, join, flush } = makeFanout();
	const a = new FakeSocket();
	join("c1", a);
	flush("c1", [entry(1)]);
	assert.equal(a.last().type, "view");
	assert.equal(a.last().seq, 1);
	// What the failed watch-call path does in server.ts before fanning out the error.
	fanout.dropBaseline("c1");
	const text = fanout.buildText("c1", { entries: [entry(1), entry(2)] });
	const parsed = JSON.parse(text);
	assert.equal(parsed.type, "view", "next flush after reset is a full view, not a patch");
	assert.equal(parsed.seq, 1, "seq restarts from the fresh baseline");
	fanout.deliver("c1", text);
	assert.equal(a.last().type, "view");
	assert.equal(a.last().seq, 1);
});

test("stringify throw consumes no seq: baseline untouched, next good flush patches from the pre-throw seq", () => {
	const { fanout, maps, join, flush } = makeFanout();
	const a = new FakeSocket();
	join("c1", a);
	flush("c1", [entry(1)]);
	const circ = entry(2) as FakeEntry & { data: { text: string; self?: unknown } };
	circ.data.self = circ;
	assert.throws(() => fanout.buildText("c1", { entries: [entry(1), circ] }), "circular entry makes the patch stringify throw");
	assert.equal(maps.states.get("c1")?.seq, 1, "state not committed for the failed flush");
	const text = fanout.buildText("c1", { entries: [entry(1), entry(2)] });
	const parsed = JSON.parse(text);
	assert.equal(parsed.type, "view-patch");
	assert.equal(parsed.seq, 2);
	assert.equal(parsed.baseSeq, 1, "patch chains onto the pre-throw broadcast seq");
	fanout.deliver("c1", text);
	assert.equal(a.last().type, "view-patch");
});

test("throwing socket: fan-out continues to the others and its baseline stays stale (reviewer LOW-1)", () => {
	const { fanout, maps, join, flush } = makeFanout();
	const a = new FakeSocket();
	const bad = new FakeSocket();
	join("c1", a);
	join("c1", bad);
	flush("c1", [entry(1)]);
	assert.equal(maps.baselines.get(bad), 1);
	bad.throws = true;
	flush("c1", [entry(1), entry(2)]); // patch seq2: a receives it, bad throws on send
	assert.equal(a.last().type, "view-patch");
	assert.equal(maps.baselines.get(a), 2);
	assert.equal(maps.baselines.get(bad), 1, "throwing socket keeps its stale baseline");
	assert.equal(bad.sent.length, 1, "nothing was delivered to the throwing socket");
	flush("c1", [entry(1), entry(2), entry(3)]); // patch seq3/baseSeq2: bad mismatches, full fallback also throws
	assert.equal(a.last().type, "view-patch");
	assert.equal(a.last().seq, 3);
	assert.equal(maps.baselines.get(bad), 1, "baseline still stale after the fallback throw");
});

// Residual (c): pending-join window. A socket that joined chatSockets but has no
// baseline yet (its initial view is still in flight) must never receive an inapplicable
// patch — the baseline-mismatch fallback sends it the full view instead (benign).
test("pending join: a no-baseline socket gets the full view for the flush, never the patch", () => {
	const { fanout, maps, join, flush } = makeFanout();
	const a = new FakeSocket();
	join("c1", a);
	flush("c1", [entry(1)]);
	assert.equal(maps.baselines.get(a), 1);
	const pending = new FakeSocket();
	join("c1", pending); // in socketsFor, but no baseline and no initial view yet
	const text = fanout.buildText("c1", { entries: [entry(1), entry(2)] });
	assert.equal(JSON.parse(text).type, "view-patch");
	fanout.deliver("c1", text);
	assert.equal(a.last().type, "view-patch", "the baselined socket gets the patch");
	const pLast = pending.last();
	assert.equal(pLast.type, "view", "the pending joiner falls back to the full view, not the patch");
	assert.equal(pLast.seq, 2);
	assert.equal(pLast.view.entries.length, 2);
	assert.equal(maps.baselines.get(pending), 2, "its baseline is now established at the flushed seq");
});

// Residual (c) tidy: when the caller passes the registry subscriber list, deliver
// honors it over chatSockets — a socketsFor-only socket receives nothing this flush.
test("deliver honors an explicit subscribers list over socketsFor", () => {
	const { fanout, maps, join, flush } = makeFanout();
	const a = new FakeSocket();
	const p = new FakeSocket();
	join("c1", a);
	join("c1", p);
	flush("c1", [entry(1)]);
	assert.equal(maps.baselines.get(a), 1);
	assert.equal(maps.baselines.get(p), 1);
	const text = fanout.buildText("c1", { entries: [entry(1), entry(2)] });
	const pSentBefore = p.sent.length;
	fanout.deliver("c1", text, [a]);
	assert.equal(a.last().type, "view-patch");
	assert.equal(a.last().seq, 2);
	assert.equal(p.sent.length, pSentBefore, "a non-subscriber in socketsFor receives nothing");
	assert.equal(maps.baselines.get(p), 1, "its baseline is untouched by a flush it did not receive");
});

// Reviewer LOW-5 (WS residuals): an explicit empty subscriber list delivers to nobody
// and leaves baselines untouched, so the next unfiltered flush self-heals via the
// baseline-mismatch full-view fallback rather than sending an inapplicable patch.
test("deliver with an explicit empty subscriber list sends nothing; next flush falls back to the full view", () => {
	const { fanout, maps, join, flush } = makeFanout();
	const a = new FakeSocket();
	join("c1", a);
	flush("c1", [entry(1)]);
	assert.equal(maps.baselines.get(a), 1);
	const text2 = fanout.buildText("c1", { entries: [entry(1), entry(2)] });
	assert.equal(JSON.parse(text2).seq, 2);
	const sentBefore = a.sent.length;
	fanout.deliver("c1", text2, []);
	assert.equal(a.sent.length, sentBefore, "an explicit empty subscriber list delivers to nobody");
	assert.equal(maps.baselines.get(a), 1, "the baseline is untouched by the undelivered flush");
	const text3 = fanout.buildText("c1", { entries: [entry(1), entry(2), entry(3)] });
	assert.equal(JSON.parse(text3).seq, 3);
	fanout.deliver("c1", text3);
	const last = a.last();
	assert.equal(last.type, "view", "the stale-baseline socket self-heals with the full view, not the patch");
	assert.equal(last.seq, 3);
	assert.equal(last.view.entries.length, 3);
	assert.equal(maps.baselines.get(a), 3, "its baseline is re-established at the flushed seq");
});

test("live: two tabs on one chat both receive live full and patch; another chat receives none", () => {
	const { fanout, join } = makeFanout();
	const a = new FakeSocket();
	const b = new FakeSocket();
	const c = new FakeSocket();
	join("c1", a);
	join("c1", b);
	join("c2", c);
	const live1 = { key: "k1", blocks: [{ kind: "thinking", text: "abc" }] };
	const text1 = fanout.buildText("c1", { entries: [entry(1)], live: live1 });
	fanout.deliver("c1", text1);
	assert.equal(a.last().type, "view");
	assert.deepEqual(a.last().live, live1);
	assert.deepEqual(b.last().live, live1);
	const live2 = { key: "k1", blocks: [{ kind: "thinking", text: "abcdef" }] };
	const text2 = fanout.buildText("c1", { entries: [entry(1)], live: live2 });
	fanout.deliver("c1", text2);
	assert.equal(a.last().type, "view-patch");
	assert.deepEqual(a.last().liveDelta, { key: "k1", appends: [{ index: 0, text: "def" }] });
	assert.equal(b.sent[b.sent.length - 1], text2, "the second tab receives the identical patch text");
	const text3 = fanout.buildText("c1", { entries: [entry(1), entry(2)], live: null });
	fanout.deliver("c1", text3);
	assert.deepEqual(a.last().liveDelta, { reset: true, live: null });
	assert.equal(c.sent.length, 0, "a socket on another chat never receives this chat's live views");
});

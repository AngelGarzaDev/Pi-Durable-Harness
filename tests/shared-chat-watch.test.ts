import { test } from "node:test";
import assert from "node:assert/strict";
import {
	SharedChatWatchRegistry,
	type SharedChatEntry,
	type SharedChatWatchDeps,
	type SharedWatchHandle,
} from "../src/ws/shared-chat-watch.ts";

interface Deferred {
	promise: Promise<void>;
	resolve: () => void;
	reject: (error: unknown) => void;
}

function deferred(): Deferred {
	let resolve!: () => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<void>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// Manual clock + timer queue for the coalescing tests: advance(ms) moves time forward,
// firing each due timer at its own due time (earliest first, insertion order on ties), so a
// timer callback observes now() === its due time and may arm further timers within the jump.
interface FakeScheduler {
	now: () => number;
	advance: (ms: number) => void;
	setTimer: (fn: () => void, ms: number) => unknown;
	clearTimer: (handle: unknown) => void;
}

function makeFakeScheduler(): FakeScheduler {
	let current = 0;
	let nextId = 1;
	const timers = new Map<number, { due: number; fn: () => void }>();
	return {
		now: () => current,
		advance(ms) {
			const target = current + ms;
			for (;;) {
				let dueId: number | undefined = undefined;
				let dueAt = Infinity;
				for (const [id, timer] of timers) {
					if (timer.due <= target && (timer.due < dueAt || (timer.due === dueAt && (dueId === undefined || id < dueId)))) {
						dueId = id;
						dueAt = timer.due;
					}
				}
				if (dueId === undefined) break;
				const timer = timers.get(dueId)!;
				timers.delete(dueId);
				current = timer.due;
				timer.fn();
			}
			current = target;
		},
		setTimer(fn, ms) {
			const id = nextId;
			nextId += 1;
			timers.set(id, { due: current + ms, fn });
			return id;
		},
		clearTimer(handle) {
			if (typeof handle === "number") timers.delete(handle);
		},
	};
}

interface FakeSubscriber {
	name: string;
}

interface FakeWatch {
	chatId: string;
	value: string;
	onValue: (value: string) => void;
	startDeferred: Deferred;
	stopDeferred: Deferred;
	startCalls: number;
	stopCalls: number;
	handle: SharedWatchHandle<string> | undefined;
}

interface Harness {
	registry: SharedChatWatchRegistry<string, FakeSubscriber>;
	scheduler: FakeScheduler;
	watches: FakeWatch[];
	builds: string[];
	deliveries: { chatId: string; text: string; subscribers: readonly FakeSubscriber[] }[];
	drains: string[];
	errors: { chatId: string; error: unknown }[];
	state: {
		buildErrorFor: string | undefined;
		drainImpl: (chatId: string, value: string) => void | Promise<void>;
		onDepsStart: ((chatId: string) => void) | undefined;
	};
}

function makeHarness(options: { coalesceMs?: number } = {}): Harness {
	// Scheduler plumbing is always wired, but coalescing stays OFF unless a test opts in:
	// the default (no options) passes coalesceMs 0, so every pre-existing test exercises
	// the immediate path exactly as before.
	const scheduler = makeFakeScheduler();
	const watches: FakeWatch[] = [];
	const builds: string[] = [];
	const deliveries: Harness["deliveries"] = [];
	const drains: string[] = [];
	const errors: Harness["errors"] = [];
	const state: Harness["state"] = {
		buildErrorFor: undefined,
		drainImpl: () => undefined,
		onDepsStart: undefined,
	};
	const deps: SharedChatWatchDeps<string, FakeSubscriber> = {
		start(chatId, onValue) {
			const startDeferred = deferred();
			const stopDeferred = deferred();
			const watch: FakeWatch = {
				chatId,
				value: `initial:${chatId}`,
				onValue,
				startDeferred,
				stopDeferred,
				startCalls: 0,
				stopCalls: 0,
				handle: undefined,
			};
			const handle: SharedWatchHandle<string> = {
				get value() {
					return watch.value;
				},
				start: () => {
					watch.startCalls += 1;
					return startDeferred.promise;
				},
				stop: () => {
					watch.stopCalls += 1;
					return stopDeferred.promise;
				},
			};
			watch.handle = handle;
			watches.push(watch);
			state.onDepsStart?.(chatId);
			return handle;
		},
		buildText(chatId, value) {
			builds.push(`${chatId}:${value}`);
			if (state.buildErrorFor === value) throw new Error(`build failed for ${value}`);
			return `text:${chatId}:${value}`;
		},
		deliver(chatId, text, subscribers) {
			deliveries.push({ chatId, text, subscribers });
		},
		drain(chatId, value) {
			drains.push(`${chatId}:${value}`);
			return state.drainImpl(chatId, value);
		},
		onError(chatId, error) {
			errors.push({ chatId, error });
		},
		coalesceMs: options.coalesceMs ?? 0,
		now: scheduler.now,
		setTimer: scheduler.setTimer,
		clearTimer: scheduler.clearTimer,
	};
	return { registry: new SharedChatWatchRegistry(deps), scheduler, watches, builds, deliveries, drains, errors, state };
}

// Acquire and let the (single, synchronously created) watch's start resolve. For a joiner on
// an already-started entry this simply re-resolves that same deferred, which is a no-op.
async function acquireStarted(harness: Harness, chatId: string, subscriber: FakeSubscriber): Promise<SharedChatEntry<string>> {
	const pending = harness.registry.acquire(chatId, subscriber);
	harness.watches[harness.watches.length - 1].startDeferred.resolve();
	return pending;
}

test("single-flight: concurrent acquires share one start and one entry; acquire never builds", async () => {
	const harness = makeHarness();
	const alice = { name: "alice" };
	const bob = { name: "bob" };
	const first = harness.registry.acquire("chat1", alice);
	const second = harness.registry.acquire("chat1", bob);
	// The creator inserted and started synchronously: one watch exists before anything resolves.
	assert.equal(harness.watches.length, 1);
	assert.equal(harness.watches[0].startCalls, 1);
	harness.watches[0].startDeferred.resolve();
	const [entry1, entry2] = await Promise.all([first, second]);
	assert.equal(entry1, entry2);
	assert.equal(entry1.chatId, "chat1");
	assert.equal(harness.registry.get("chat1"), entry1);
	assert.equal(harness.registry.subscriberCount("chat1"), 2);
	assert.equal(entry1.subscriberCount, 2);
	assert.deepEqual(harness.builds, []);
	assert.deepEqual(harness.deliveries, []);
});

test("an update builds once and delivers the identical text to every subscriber, draining once", async () => {
	const harness = makeHarness();
	const alice = { name: "alice" };
	const bob = { name: "bob" };
	await acquireStarted(harness, "chat1", alice);
	const entry = await acquireStarted(harness, "chat1", bob);
	assert.equal(entry.subscriberCount, 2);

	harness.watches[0].onValue("v1");
	assert.deepEqual(harness.builds, ["chat1:v1"]);
	assert.equal(harness.deliveries.length, 1);
	assert.equal(harness.deliveries[0].chatId, "chat1");
	assert.equal(harness.deliveries[0].text, "text:chat1:v1");
	assert.deepEqual(harness.deliveries[0].subscribers, [alice, bob]);
	assert.deepEqual(harness.drains, ["chat1:v1"]);
});

test("drain in-flight guard: updates still build+deliver but do not drain again until it settles", async () => {
	const harness = makeHarness();
	const drainDeferred = deferred();
	harness.state.drainImpl = () => drainDeferred.promise;
	await acquireStarted(harness, "chat1", { name: "alice" });

	harness.watches[0].onValue("v1");
	assert.deepEqual(harness.drains, ["chat1:v1"]);
	harness.watches[0].onValue("v2");
	assert.deepEqual(harness.builds, ["chat1:v1", "chat1:v2"]);
	assert.equal(harness.deliveries.length, 2);
	assert.deepEqual(harness.drains, ["chat1:v1"]);

	drainDeferred.resolve();
	await tick();
	// Settling alone trailing-drains the mid-drain value: no further update needed.
	assert.deepEqual(harness.drains, ["chat1:v1", "chat1:v2"]);
	harness.watches[0].onValue("v3");
	assert.deepEqual(harness.builds, ["chat1:v1", "chat1:v2", "chat1:v3"]);
	assert.equal(harness.deliveries.length, 3);
	assert.deepEqual(harness.drains, ["chat1:v1", "chat1:v2", "chat1:v3"]);
});

test("release: one of two does not stop; the last stops synchronously and clears the entry", async () => {
	const harness = makeHarness();
	const alice = { name: "alice" };
	const bob = { name: "bob" };
	await acquireStarted(harness, "chat1", alice);
	await acquireStarted(harness, "chat1", bob);

	await harness.registry.release("chat1", alice);
	assert.equal(harness.watches[0].stopCalls, 0);
	assert.equal(harness.registry.subscriberCount("chat1"), 1);
	assert.notEqual(harness.registry.get("chat1"), undefined);

	const lastRelease = harness.registry.release("chat1", bob);
	// Deletion and stop happen synchronously, before the stop promise settles.
	assert.equal(harness.watches[0].stopCalls, 1);
	assert.equal(harness.registry.get("chat1"), undefined);
	assert.equal(harness.registry.subscriberCount("chat1"), 0);
	harness.watches[0].stopDeferred.resolve();
	await lastRelease;
	assert.equal(harness.watches[0].stopCalls, 1);
});

test("a late callback after the last release is dropped: no build, deliver or drain", async () => {
	const harness = makeHarness();
	const alice = { name: "alice" };
	await acquireStarted(harness, "chat1", alice);
	harness.watches[0].onValue("v1");
	assert.deepEqual(harness.builds, ["chat1:v1"]);

	const releasePromise = harness.registry.release("chat1", alice);
	harness.watches[0].stopDeferred.resolve();
	await releasePromise;
	harness.watches[0].onValue("late");
	assert.deepEqual(harness.builds, ["chat1:v1"]);
	assert.equal(harness.deliveries.length, 1);
	assert.deepEqual(harness.drains, ["chat1:v1"]);
	assert.deepEqual(harness.errors, []);
});

test("join during stopping: waits for the stop, then creates a fresh entry (start called again)", async () => {
	const harness = makeHarness();
	const alice = { name: "alice" };
	const bob = { name: "bob" };
	const oldEntry = await acquireStarted(harness, "chat1", alice);

	const releasePromise = harness.registry.release("chat1", alice);
	assert.equal(harness.watches[0].stopCalls, 1);
	const joinPromise = harness.registry.acquire("chat1", bob);
	assert.equal(harness.watches.length, 1);

	harness.watches[0].stopDeferred.resolve();
	await releasePromise;
	await tick();
	assert.equal(harness.watches.length, 2);
	assert.equal(harness.watches[1].startCalls, 1);
	harness.watches[1].startDeferred.resolve();
	const newEntry = await joinPromise;
	assert.notEqual(newEntry, oldEntry);
	assert.equal(harness.registry.get("chat1"), newEntry);
	assert.equal(harness.registry.subscriberCount("chat1"), 1);
	assert.equal(newEntry.subscriberCount, 1);
});

test("buildText throws: onError recorded, no deliver/drain for that update, entry survives and recovers", async () => {
	const harness = makeHarness();
	harness.state.buildErrorFor = "bad";
	const entry = await acquireStarted(harness, "chat1", { name: "alice" });

	harness.watches[0].onValue("bad");
	assert.equal(harness.errors.length, 1);
	assert.equal(harness.errors[0].chatId, "chat1");
	assert.match(String((harness.errors[0].error as Error).message), /build failed for bad/);
	assert.deepEqual(harness.deliveries, []);
	assert.deepEqual(harness.drains, []);
	assert.equal(harness.registry.get("chat1"), entry);
	assert.equal(entry.getValue(), "bad");

	harness.watches[0].onValue("good");
	assert.equal(harness.errors.length, 1);
	assert.equal(harness.deliveries.length, 1);
	assert.equal(harness.deliveries[0].text, "text:chat1:good");
	assert.deepEqual(harness.drains, ["chat1:good"]);
});

test("getValue: handle.value until the first callback, then the callback value", async () => {
	const harness = makeHarness();
	const entry = await acquireStarted(harness, "chat1", { name: "alice" });
	assert.equal(entry.getValue(), "initial:chat1");
	harness.watches[0].value = "initial2:chat1";
	assert.equal(entry.getValue(), "initial2:chat1");

	harness.watches[0].onValue("v1");
	assert.equal(entry.getValue(), "v1");
	harness.watches[0].value = "something-else";
	assert.equal(entry.getValue(), "v1");
});

test("stopAll stops the watches for two different chats and clears both", async () => {
	const harness = makeHarness();
	await acquireStarted(harness, "chat1", { name: "alice" });
	await acquireStarted(harness, "chat2", { name: "bob" });
	harness.watches[0].onValue("v1");
	harness.watches[1].onValue("v2");

	const stopping = harness.registry.stopAll();
	assert.equal(harness.watches[0].stopCalls, 1);
	assert.equal(harness.watches[1].stopCalls, 1);
	assert.equal(harness.registry.get("chat1"), undefined);
	assert.equal(harness.registry.get("chat2"), undefined);
	assert.equal(harness.registry.subscriberCount("chat1"), 0);
	assert.equal(harness.registry.subscriberCount("chat2"), 0);
	harness.watches[0].stopDeferred.resolve();
	harness.watches[1].stopDeferred.resolve();
	await stopping;

	harness.watches[0].onValue("late1");
	harness.watches[1].onValue("late2");
	assert.deepEqual(harness.builds, ["chat1:v1", "chat2:v2"]);
	assert.equal(harness.deliveries.length, 2);
});

test("start rejection: onError recorded, entry dropped, acquire rejects and a later acquire retries fresh", async () => {
	const harness = makeHarness();
	const pending = harness.registry.acquire("chat1", { name: "alice" });
	harness.watches[0].startDeferred.reject(new Error("start failed"));
	await assert.rejects(pending, /start failed/);
	assert.equal(harness.errors.length, 1);
	assert.equal(harness.errors[0].chatId, "chat1");
	assert.match(String((harness.errors[0].error as Error).message), /start failed/);
	assert.equal(harness.registry.get("chat1"), undefined);
	assert.equal(harness.registry.subscriberCount("chat1"), 0);

	const retry = harness.registry.acquire("chat1", { name: "bob" });
	assert.equal(harness.watches.length, 2);
	harness.watches[1].startDeferred.resolve();
	const entry = await retry;
	assert.equal(harness.registry.get("chat1"), entry);
	assert.equal(harness.registry.subscriberCount("chat1"), 1);
});


test("re-entrant acquire from inside deps.start joins the same entry instead of hanging", async () => {
	const startDeferred = deferred();
	let startCalls = 0;
	let reentrant: Promise<SharedChatEntry<string>> | undefined = undefined;
	let registry!: SharedChatWatchRegistry<string, FakeSubscriber>;
	const deps: SharedChatWatchDeps<string, FakeSubscriber> = {
		start(chatId, onValue) {
			startCalls += 1;
			void chatId;
			void onValue;
			reentrant = registry.acquire("chat1", { name: "reentrant" });
			return {
				value: "initial:chat1",
				start: () => startDeferred.promise,
				stop: () => undefined,
			};
		},
		buildText: (chatId, value) => `text:${chatId}:${value}`,
		deliver: () => undefined,
		drain: () => undefined,
	};
	registry = new SharedChatWatchRegistry(deps);
	const creator = registry.acquire("chat1", { name: "creator" });
	startDeferred.resolve();
	const [creatorEntry, reentrantEntry] = await Promise.all([creator, reentrant!]);
	assert.equal(startCalls, 1);
	assert.equal(reentrantEntry, creatorEntry);
	assert.equal(registry.subscriberCount("chat1"), 2);
});

test("release re-entrantly during deps.start: watch never started, stopped once, acquire rejects", async () => {
	let startCalls = 0;
	let stopCalls = 0;
	let released: Promise<void> | undefined = undefined;
	const creatorSub = { name: "creator" };
	let registry!: SharedChatWatchRegistry<string, FakeSubscriber>;
	const deps: SharedChatWatchDeps<string, FakeSubscriber> = {
		start() {
			released = registry.release("chat1", creatorSub);
			return {
				value: "initial:chat1",
				start: () => {
					startCalls += 1;
					return Promise.resolve();
				},
				stop: () => {
					stopCalls += 1;
				},
			};
		},
		buildText: (chatId, value) => `text:${chatId}:${value}`,
		deliver: () => undefined,
		drain: () => undefined,
	};
	registry = new SharedChatWatchRegistry(deps);
	const pending = registry.acquire("chat1", creatorSub);
	await assert.rejects(pending, /released before it started/);
	await released!;
	assert.equal(startCalls, 0);
	assert.equal(stopCalls, 1);
	assert.equal(registry.get("chat1"), undefined);
});

test("release while start is pending: acquire rejects and the watch is stopped once", async () => {
	const harness = makeHarness();
	const sub = { name: "alice" };
	const pending = harness.registry.acquire("chat1", sub);
	assert.equal(harness.watches.length, 1);
	const released = harness.registry.release("chat1", sub);
	assert.equal(harness.watches[0].stopCalls, 1);
	harness.watches[0].startDeferred.resolve();
	await assert.rejects(pending, /released before it started/);
	harness.watches[0].stopDeferred.resolve();
	await released;
	assert.equal(harness.registry.get("chat1"), undefined);
});

test("releasing a joiner queued behind a stop cancels its acquire (no phantom subscriber)", async () => {
	const harness = makeHarness();
	const first = { name: "first" };
	const joiner = { name: "joiner" };
	await acquireStarted(harness, "chat1", first);
	const releasedFirst = harness.registry.release("chat1", first);
	assert.equal(harness.watches[0].stopCalls, 1);
	assert.equal(harness.registry.get("chat1"), undefined);
	const pendingJoin = harness.registry.acquire("chat1", joiner);
	const releasedJoiner = harness.registry.release("chat1", joiner);
	harness.watches[0].stopDeferred.resolve();
	await assert.rejects(pendingJoin, /cancelled by release/);
	await releasedFirst;
	await releasedJoiner;
	assert.equal(harness.watches.length, 1);
	assert.equal(harness.registry.get("chat1"), undefined);
	assert.equal(harness.registry.subscriberCount("chat1"), 0);
});

test("drain guard is per chat across generations: fresh entry does not drain while previous drain is pending", async () => {
	const harness = makeHarness();
	const drainDeferred = deferred();
	harness.state.drainImpl = () => drainDeferred.promise;
	const first = { name: "first" };
	await acquireStarted(harness, "chat1", first);
	harness.watches[0].onValue("v1");
	assert.deepEqual(harness.drains, ["chat1:v1"]);
	const released = harness.registry.release("chat1", first);
	harness.watches[0].stopDeferred.resolve();
	await released;
	const secondPending = harness.registry.acquire("chat1", { name: "second" });
	harness.watches[1].startDeferred.resolve();
	await secondPending;
	harness.watches[1].onValue("v2");
	assert.deepEqual(harness.builds, ["chat1:v1", "chat1:v2"]);
	assert.deepEqual(harness.drains, ["chat1:v1"]);
	drainDeferred.resolve();
	await tick();
	// The fresh entry's mid-drain value trailing-drains on settle, before any new update.
	assert.deepEqual(harness.drains, ["chat1:v1", "chat1:v2"]);
	harness.watches[1].onValue("v3");
	assert.deepEqual(harness.drains, ["chat1:v1", "chat1:v2", "chat1:v3"]);
});

test("stopAll also stops an entry created by a join queued behind a stop", async () => {
	const harness = makeHarness();
	const first = { name: "first" };
	const joiner = { name: "joiner" };
	await acquireStarted(harness, "chat1", first);
	const released = harness.registry.release("chat1", first);
	const joining = harness.registry.acquire("chat1", joiner);
	const stoppingAll = harness.registry.stopAll();
	harness.watches[0].stopDeferred.resolve();
	await tick();
	assert.equal(harness.watches.length, 2);
	assert.equal(harness.watches[1].stopCalls, 1);
	harness.watches[1].startDeferred.resolve();
	harness.watches[1].stopDeferred.resolve();
	await assert.rejects(joining, /released before it started/);
	await stoppingAll;
	await released;
	assert.equal(harness.registry.get("chat1"), undefined);
});

test("start rejection after release does not settle the pending stop early (no overlap for a queued joiner)", async () => {
	const harness = makeHarness();
	const alice = { name: "alice" };
	const bob = { name: "bob" };
	const alicePending = harness.registry.acquire("chat1", alice);
	const aliceRejection = assert.rejects(alicePending, /start failed/);
	assert.equal(harness.watches.length, 1);

	const releasedAlice = harness.registry.release("chat1", alice);
	assert.equal(harness.watches[0].stopCalls, 1);
	assert.equal(harness.registry.get("chat1"), undefined);

	let bobSettled = false;
	const bobPending = harness.registry.acquire("chat1", bob);
	void bobPending.then(
		() => {
			bobSettled = true;
		},
		() => {
			bobSettled = true;
		},
	);

	harness.watches[0].startDeferred.reject(new Error("start failed"));
	await tick();
	await aliceRejection;
	// failStart must not resolve the still-pending stop: bob creates no overlapping watch yet.
	assert.equal(harness.watches.length, 1);
	assert.equal(bobSettled, false);
	assert.equal(harness.registry.get("chat1"), undefined);
	assert.equal(harness.errors.length, 1);
	assert.equal(harness.errors[0].chatId, "chat1");
	assert.match(String((harness.errors[0].error as Error).message), /start failed/);

	harness.watches[0].stopDeferred.resolve();
	await tick();
	assert.equal(harness.watches.length, 2);
	assert.equal(harness.watches[1].startCalls, 1);
	assert.equal(bobSettled, false);

	harness.watches[1].startDeferred.resolve();
	const bobEntry = await bobPending;
	assert.equal(harness.registry.get("chat1"), bobEntry);
	assert.equal(harness.registry.subscriberCount("chat1"), 1);
	assert.equal(bobEntry.subscriberCount, 1);
	await releasedAlice;
});

test("a joiner queued through a second stop registers a fresh token; a peer through the same stop still joins", async () => {
	const harness = makeHarness();
	const first = { name: "first" };
	const creator = { name: "creator" };
	const joiner = { name: "joiner" };
	const peer = { name: "peer" };
	await acquireStarted(harness, "chat1", first);

	const releasedFirst = harness.registry.release("chat1", first);
	assert.equal(harness.watches[0].stopCalls, 1);
	// All three queue behind the first stop, in this order. When it settles the creator
	// wakes first and creates the fresh entry; releasing the creator re-entrantly from
	// inside that creation (before handle.start runs) stops the fresh entry at once, so
	// the joiner and the peer wake to find it already stopping and queue behind the
	// second stop instead. (The creator path returns via #awaitReady, so the creator
	// itself cannot loop back and re-queue; the re-queuing subscribers are the later
	// joiners queued behind the first stop.)
	const creatorPending = harness.registry.acquire("chat1", creator);
	const joinerPending = harness.registry.acquire("chat1", joiner);
	const peerPending = harness.registry.acquire("chat1", peer);
	let joinerSettled = false;
	void joinerPending.then(
		() => {
			joinerSettled = true;
		},
		() => {
			joinerSettled = true;
		},
	);
	let peerSettled = false;
	void peerPending.then(
		() => {
			peerSettled = true;
		},
		() => {
			peerSettled = true;
		},
	);

	let releasedCreator: Promise<void> | undefined = undefined;
	harness.state.onDepsStart = () => {
		harness.state.onDepsStart = undefined;
		releasedCreator = harness.registry.release("chat1", creator);
	};
	harness.watches[0].stopDeferred.resolve();
	const creatorRejection = assert.rejects(creatorPending, /released before it started/);
	await tick();
	await creatorRejection;
	assert.equal(harness.watches.length, 2);
	assert.equal(harness.watches[1].stopCalls, 1);
	assert.equal(harness.watches[1].startCalls, 0);
	assert.equal(harness.registry.get("chat1"), undefined);
	assert.equal(harness.registry.subscriberCount("chat1"), 0);
	assert.equal(joinerSettled, false);
	assert.equal(peerSettled, false);
	assert.deepEqual(harness.errors, []);

	// Release the joiner while it is queued behind the second stop: only its fresh
	// pending token is cancelled. Resolving that stop settles it as cancelled and
	// creates no watch for it, while the peer (same second-stop queue, not released)
	// joins fresh -- which a stale, reused token would spuriously cancel instead.
	const releasedJoiner = harness.registry.release("chat1", joiner);
	await tick();
	assert.equal(joinerSettled, false);
	assert.equal(harness.watches.length, 2);

	harness.watches[1].stopDeferred.resolve();
	const joinerRejection = assert.rejects(joinerPending, /cancelled by release/);
	await tick();
	await joinerRejection;
	assert.equal(joinerSettled, true);
	assert.equal(harness.watches.length, 3);
	assert.equal(harness.watches[2].startCalls, 1);
	assert.equal(peerSettled, false);

	harness.watches[2].startDeferred.resolve();
	const peerEntry = await peerPending;
	assert.equal(peerSettled, true);
	assert.equal(harness.registry.get("chat1"), peerEntry);
	assert.equal(harness.registry.subscriberCount("chat1"), 1);
	assert.equal(peerEntry.subscriberCount, 1);
	harness.watches[2].onValue("after-second-stop");
	assert.equal(harness.deliveries.length, 1);
	assert.deepEqual(harness.deliveries[0].subscribers, [peer]);
	assert.deepEqual(harness.drains, ["chat1:after-second-stop"]);
	await releasedCreator!;
	await releasedFirst;
	await releasedJoiner;
});

test("release during fresh-entry creation cancels a joiner still queued behind the previous stop", async () => {
	const harness = makeHarness();
	const first = { name: "first" };
	const creator = { name: "creator" };
	const joiner = { name: "joiner" };
	await acquireStarted(harness, "chat1", first);

	const releasedFirst = harness.registry.release("chat1", first);
	assert.equal(harness.watches[0].stopCalls, 1);
	// Both queue behind the first stop. The creator wakes first and creates the fresh
	// entry; the joiner has not woken yet, so at that moment it is still a pending join
	// behind the stop while the fresh entry is already live. Releasing it from inside
	// deps.start must cancel that pending token unconditionally (fix 3), not just look
	// at the live entry's subscribers (where the joiner is not present yet).
	const creatorPending = harness.registry.acquire("chat1", creator);
	const joinerPending = harness.registry.acquire("chat1", joiner);
	let creatorSettled = false;
	void creatorPending.then(
		() => {
			creatorSettled = true;
		},
		() => {
			creatorSettled = true;
		},
	);

	let releasedJoiner: Promise<void> | undefined = undefined;
	harness.state.onDepsStart = () => {
		harness.state.onDepsStart = undefined;
		releasedJoiner = harness.registry.release("chat1", joiner);
	};
	harness.watches[0].stopDeferred.resolve();
	const joinerRejection = assert.rejects(joinerPending, /cancelled by release/);
	await tick();
	await joinerRejection;

	assert.equal(harness.watches.length, 2);
	assert.equal(harness.watches[1].startCalls, 1);
	assert.equal(creatorSettled, false);
	const freshEntry = harness.registry.get("chat1");
	assert.notEqual(freshEntry, undefined);
	assert.equal(freshEntry!.subscriberCount, 1);
	assert.equal(harness.registry.subscriberCount("chat1"), 1);
	assert.notEqual(releasedJoiner, undefined);

	harness.watches[1].startDeferred.resolve();
	const creatorEntry = await creatorPending;
	assert.equal(creatorSettled, true);
	assert.equal(creatorEntry, freshEntry);
	assert.equal(creatorEntry.subscriberCount, 1);
	assert.equal(harness.registry.subscriberCount("chat1"), 1);

	harness.watches[1].onValue("v1");
	assert.equal(harness.deliveries.length, 1);
	assert.deepEqual(harness.deliveries[0].subscribers, [creator]);
	assert.deepEqual(harness.drains, ["chat1:v1"]);
	assert.deepEqual(harness.errors, []);
	await releasedJoiner!;
	await releasedFirst;
});

test("a drain thenable whose then getter throws clears the draining marker and reports via onError", async () => {
	const harness = makeHarness();
	await acquireStarted(harness, "chat1", { name: "alice" });

	const evil = new Error("evil then getter");
	const evilThenable: Record<string, unknown> = {};
	Object.defineProperty(evilThenable, "then", {
		get() {
			throw evil;
		},
	});
	harness.state.drainImpl = () => evilThenable as unknown as Promise<void>;

	harness.watches[0].onValue("v1");
	assert.deepEqual(harness.drains, ["chat1:v1"]);
	assert.equal(harness.errors.length, 1);
	assert.equal(harness.errors[0].chatId, "chat1");
	assert.equal(harness.errors[0].error, evil);

	// The marker was cleared despite the throwing then getter, so the next update drains again.
	harness.state.drainImpl = () => undefined;
	harness.watches[0].onValue("v2");
	assert.deepEqual(harness.drains, ["chat1:v1", "chat1:v2"]);
	assert.equal(harness.deliveries.length, 2);
	assert.equal(harness.errors.length, 1);
});

test("coalescing burst: 20 synchronous updates build/deliver/drain once, then once more with the latest after the window", async () => {
	const harness = makeHarness({ coalesceMs: 100 });
	await acquireStarted(harness, "chat1", { name: "alice" });

	for (let i = 0; i < 20; i += 1) harness.watches[0].onValue(`v${i}`);
	// Only the leading update flushed; v1..v19 are held as one pending latest.
	assert.deepEqual(harness.builds, ["chat1:v0"]);
	assert.equal(harness.deliveries.length, 1);
	assert.equal(harness.deliveries[0].text, "text:chat1:v0");
	assert.deepEqual(harness.drains, ["chat1:v0"]);

	harness.scheduler.advance(100);
	assert.deepEqual(harness.builds, ["chat1:v0", "chat1:v19"]);
	assert.equal(harness.deliveries.length, 2);
	assert.equal(harness.deliveries[1].text, "text:chat1:v19");
	assert.deepEqual(harness.drains, ["chat1:v0", "chat1:v19"]);
	assert.deepEqual(harness.errors, []);
});

test("coalescing continuous: updates every 10 fake-ms x100 deliver at most 11 times and end on the latest", async () => {
	const harness = makeHarness({ coalesceMs: 100 });
	await acquireStarted(harness, "chat1", { name: "alice" });

	for (let i = 0; i < 100; i += 1) {
		harness.watches[0].onValue(`v${i}`);
		harness.scheduler.advance(10);
	}
	assert.ok(harness.deliveries.length <= 11, `expected at most 11 deliveries, got ${harness.deliveries.length}`);
	assert.equal(harness.builds.length, harness.deliveries.length);
	assert.equal(harness.drains.length, harness.deliveries.length);
	assert.equal(harness.deliveries[harness.deliveries.length - 1].text, "text:chat1:v99");
	assert.equal(harness.drains[harness.drains.length - 1], "chat1:v99");
	assert.deepEqual(harness.errors, []);
});

test("coalescing release-to-zero with a pending update drops it: advancing produces nothing", async () => {
	const harness = makeHarness({ coalesceMs: 100 });
	const alice = { name: "alice" };
	await acquireStarted(harness, "chat1", alice);
	harness.watches[0].onValue("v1");
	harness.watches[0].onValue("v2");
	assert.deepEqual(harness.builds, ["chat1:v1"]);

	const released = harness.registry.release("chat1", alice);
	harness.watches[0].stopDeferred.resolve();
	await released;
	harness.scheduler.advance(1_000);
	assert.deepEqual(harness.builds, ["chat1:v1"]);
	assert.equal(harness.deliveries.length, 1);
	assert.deepEqual(harness.drains, ["chat1:v1"]);
	assert.deepEqual(harness.errors, []);
});

test("coalescing stopAll with a pending update drops it: advancing produces nothing", async () => {
	const harness = makeHarness({ coalesceMs: 100 });
	await acquireStarted(harness, "chat1", { name: "alice" });
	harness.watches[0].onValue("v1");
	harness.watches[0].onValue("v2");
	assert.deepEqual(harness.builds, ["chat1:v1"]);

	const stopping = harness.registry.stopAll();
	harness.watches[0].stopDeferred.resolve();
	await stopping;
	harness.scheduler.advance(1_000);
	assert.deepEqual(harness.builds, ["chat1:v1"]);
	assert.equal(harness.deliveries.length, 1);
	assert.deepEqual(harness.drains, ["chat1:v1"]);
	assert.deepEqual(harness.errors, []);
});

test("coalescing getValue during pending returns the latest value, not the last delivered one", async () => {
	const harness = makeHarness({ coalesceMs: 100 });
	const entry = await acquireStarted(harness, "chat1", { name: "alice" });
	harness.watches[0].onValue("v1");
	harness.watches[0].onValue("v2");
	assert.equal(entry.getValue(), "v2");
	assert.deepEqual(harness.builds, ["chat1:v1"]);

	harness.scheduler.advance(100);
	assert.equal(entry.getValue(), "v2");
	assert.deepEqual(harness.builds, ["chat1:v1", "chat1:v2"]);
	assert.equal(harness.deliveries.length, 2);
});

test("coalescing build throw at flush: onError once, no deliver/drain, and the next update recovers", async () => {
	const harness = makeHarness({ coalesceMs: 100 });
	harness.state.buildErrorFor = "bad";
	await acquireStarted(harness, "chat1", { name: "alice" });
	harness.watches[0].onValue("v1");
	harness.watches[0].onValue("bad");
	assert.deepEqual(harness.errors, []);

	harness.scheduler.advance(100);
	assert.deepEqual(harness.builds, ["chat1:v1", "chat1:bad"]);
	assert.equal(harness.errors.length, 1);
	assert.equal(harness.errors[0].chatId, "chat1");
	assert.match(String((harness.errors[0].error as Error).message), /build failed for bad/);
	assert.equal(harness.deliveries.length, 1);
	assert.deepEqual(harness.drains, ["chat1:v1"]);

	// The throwing flush consumed its slot, so the recovery update is held pending and
	// flushes at the next window end rather than hammering buildText immediately.
	harness.watches[0].onValue("good");
	assert.equal(harness.deliveries.length, 1);
	harness.scheduler.advance(100);
	assert.equal(harness.errors.length, 1);
	assert.equal(harness.deliveries.length, 2);
	assert.equal(harness.deliveries[1].text, "text:chat1:good");
	assert.deepEqual(harness.drains, ["chat1:v1", "chat1:good"]);
});

test("coalescing two chats have independent timers and last-flush windows", async () => {
	const harness = makeHarness({ coalesceMs: 100 });
	await acquireStarted(harness, "chat1", { name: "alice" });
	await acquireStarted(harness, "chat2", { name: "bob" });
	harness.watches[0].onValue("a1");
	harness.scheduler.advance(50);
	harness.watches[1].onValue("b1");
	harness.watches[0].onValue("a2");
	harness.watches[1].onValue("b2");
	assert.deepEqual(harness.builds, ["chat1:a1", "chat2:b1"]);

	// chat1's window ends at t=100, chat2's at t=150: only chat1 flushes here.
	harness.scheduler.advance(50);
	assert.deepEqual(harness.builds, ["chat1:a1", "chat2:b1", "chat1:a2"]);
	assert.equal(harness.deliveries[harness.deliveries.length - 1].text, "text:chat1:a2");
	assert.deepEqual(harness.drains, ["chat1:a1", "chat2:b1", "chat1:a2"]);

	harness.scheduler.advance(50);
	assert.deepEqual(harness.builds, ["chat1:a1", "chat2:b1", "chat1:a2", "chat2:b2"]);
	assert.equal(harness.deliveries[harness.deliveries.length - 1].text, "text:chat2:b2");
	assert.deepEqual(harness.drains, ["chat1:a1", "chat2:b1", "chat1:a2", "chat2:b2"]);
	assert.deepEqual(harness.errors, []);
});

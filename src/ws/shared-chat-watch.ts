// Shared per-chat watch registry (Arch C3a): one watch per chat, however many sockets are
// viewing it — the shared counterpart to WorkingTracker's single shared watches. Today's
// per-socket conv.watch builds, stringifies and sends the same view once per socket and
// drains queued messages per socket; the registry instead builds once per update, fans the
// identical text out to every subscriber socket and drains once. All server-specific work is
// injected (deps): the caller supplies the watch (start), the view builder (buildText, backed
// later by buildViewPayload), the socket fan-out (deliver) and the queue drain (drain), so this
// module stays pure — no server or pi-durable imports, no runtime deps. Acquire never builds:
// a joining socket rebuilds its own initial view from entry.getValue() (wiring is C3b).
//
// Semantics worth noting:
// - Single-flight: the first acquire for a chat inserts the entry synchronously (before any
//   await) and starts the one watch; concurrent acquires join that entry and share its
//   ready promise. A start failure reports via onError, drops the entry if it is still
//   current, and rejects every waiter on ready.
// - Late callbacks are dropped: onValue only runs while its entry is still the map's current
//   entry for the chat, at the generation captured when the watch was created, and not
//   stopping. Releasing the last subscriber (or stopAll) bumps the generation first.
// - A buildText throw reports via onError and skips deliver+drain for that update only; the
//   value is still recorded as lastValue and the entry survives. A deliver throw reports via
//   onError but the update still drains. drain runs at most once at a time per chat: while a
//   drain promise is pending, further updates build+deliver but do not drain again.
// - Joining during a stop awaits the in-flight stop, then creates a fresh entry (start is
//   called again), so a new watch never overlaps the dying one. Subscriber identity is by
//   inclusion: acquiring twice with the same subscriber counts twice, release removes one.
// - onError is a pure observer: its own throws are swallowed so it can never break the
//   registry, and release/stopAll never reject.
// - An acquire that loses its entry before start settles (last release / stopAll)
//   rejects rather than resolving to a dead entry; releasing a socket whose acquire
//   is still queued behind a stop cancels that acquire, so no phantom subscriber of
//   the next entry is created after the socket is gone.
// - A handle stop must settle: there is no timeout, so a never-settling stop blocks
//   joiners for that chat (and stopAll) indefinitely. stopAll loops until no live or
//   stopping entry remains, which also stops an entry created by a join that lands
//   while shutdown stops are settling.
// - Coalescing (optional deps.coalesceMs, default 0 = immediate): #onValue still records
//   lastValue synchronously, so getValue() is always latest, but build->deliver->drain may
//   be deferred — a leading flush when now-lastFlush >= coalesceMs, otherwise the latest
//   value is held pending and ONE timer for lastFlush+coalesceMs flushes it (later updates
//   overwrite pending without resetting the timer). Stop/start-failure drops pending
//   without flushing.
export interface SharedWatchHandle<Value> {
	value: Value;
	start: () => Promise<void>;
	stop: () => Promise<void> | void;
}

export interface SharedChatWatchDeps<Value, Subscriber> {
	start: (chatId: string, onValue: (value: Value) => void) => SharedWatchHandle<Value>;
	buildText: (chatId: string, value: Value) => string;
	deliver: (chatId: string, text: string, subscribers: readonly Subscriber[]) => void;
	drain: (chatId: string, value: Value) => void | Promise<void>;
	onError?: (chatId: string, error: unknown) => void;
	// Arch D1 view coalescing: minimum ms between flushes per chat. Default 0 = today's
	// immediate build->deliver->drain on every update. now/setTimer/clearTimer are injected
	// for tests; the real-timer defaults are unref'd so a pending flush never keeps the
	// process alive.
	coalesceMs?: number;
	now?: () => number;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
}

export interface SharedChatEntry<Value> {
	readonly chatId: string;
	readonly ready: Promise<void>;
	getValue(): Value;
	readonly subscriberCount: number;
}

class ChatWatchEntry<Value, Subscriber> implements SharedChatEntry<Value> {
	readonly chatId: string;
	// Deferred settled exactly once by the creator path: resolved when start resolves
	// (even if the entry was released meanwhile; #awaitReady rechecks currency and
	// rejects in that case), rejected when start fails. Created at entry construction,
	// before deps.start runs, so even a re-entrant acquire from inside deps.start or
	// handle.start() chains onto the real settlement instead of a placeholder.
	readonly ready: Promise<void>;
	readyResolve: (() => void) | undefined = undefined;
	readyReject: ((error: unknown) => void) | undefined = undefined;
	readySettled = false;
	handle: SharedWatchHandle<Value> | undefined = undefined;
	subscribers: Subscriber[] = [];
	generation = 0;
	stopping = false;
	stopPromise: Promise<void> | undefined = undefined;
	stopResolve: (() => void) | undefined = undefined;
	stopInvoked = false;
	hasValue = false;
	lastValue: Value | undefined = undefined;
	// Coalescing state (Arch D1): latest held value awaiting the window-end flush, its
	// armed timer (armed-flag + unknown handle, so clearTimer is never called with
	// undefined), and when the last flush started (-Infinity so the first update leads).
	pendingValue: Value | undefined = undefined;
	hasPending = false;
	timerHandle: unknown = undefined;
	timerArmed = false;
	lastFlushAt = -Infinity;

	constructor(chatId: string) {
		this.chatId = chatId;
		this.ready = new Promise<void>((resolve, reject) => {
			this.readyResolve = () => resolve(undefined);
			this.readyReject = (error: unknown) => reject(error);
		});
	}

	get subscriberCount(): number {
		return this.subscribers.length;
	}

	getValue(): Value {
		if (this.hasValue) return this.lastValue as Value;
		if (this.handle !== undefined) return this.handle.value;
		throw new Error(`shared chat watch ${this.chatId} has no value yet`);
	}
}

export class SharedChatWatchRegistry<Value, Subscriber = unknown> {
	readonly #deps: SharedChatWatchDeps<Value, Subscriber>;
	readonly #coalesceMs: number;
	readonly #now: () => number;
	readonly #setTimer: (fn: () => void, ms: number) => unknown;
	readonly #clearTimer: (handle: unknown) => void;
	readonly #entries = new Map<string, ChatWatchEntry<Value, Subscriber>>();
	// Entries deleted from #entries whose stop is still in flight, so an acquire landing
	// during the stop waits for it (then re-acquires fresh) instead of overlapping watches.
	readonly #stopping = new Map<string, ChatWatchEntry<Value, Subscriber>>();
	// Chats with a drain currently in flight, across entry generations: a fresh entry
	// must not drain while the previous generation drain is still pending.
	readonly #draining = new Set<string>();
	// Latest value that arrived while a drain for its chat was in flight (per chat, across
	// generations, like #draining). Settling the in-flight drain re-drains it once, so a
	// stranded queued message does not wait for a further update that may never come.
	readonly #drainPending = new Map<string, { entry: ChatWatchEntry<Value, Subscriber>; value: Value }>();
	// Acquires queued behind an in-flight stop, by chat; release cancels the matching
	// one so a disconnected socket cannot become a phantom subscriber of the next entry.
	readonly #pendingJoins = new Map<string, { subscriber: Subscriber }[]>();

	constructor(deps: SharedChatWatchDeps<Value, Subscriber>) {
		this.#deps = deps;
		this.#coalesceMs = deps.coalesceMs ?? 0;
		this.#now = deps.now ?? (() => Date.now());
		this.#setTimer =
			deps.setTimer ??
			((fn, ms) => {
				const timer = setTimeout(fn, ms);
				if (typeof timer === "object" && timer !== null && "unref" in timer) {
					(timer as { unref: () => void }).unref();
				}
				return timer;
			});
		this.#clearTimer =
			deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
	}

	/** The live entry for a chat (still starting, started, or between updates), if any. */
	get(chatId: string): SharedChatEntry<Value> | undefined {
		return this.#entries.get(chatId);
	}

	subscriberCount(chatId: string): number {
		return this.#entries.get(chatId)?.subscribers.length ?? 0;
	}

	/**
	 * Join (or create) the shared watch for a chat. Resolves with the entry once its start
	 * has resolved; rejects if start rejects. Never calls buildText — the joining socket
	 * builds its own initial view from entry.getValue().
	 */
	async acquire(chatId: string, subscriber: Subscriber): Promise<SharedChatEntry<Value>> {
		let pendingJoin: { subscriber: Subscriber } | undefined = undefined;
		for (;;) {
			const existing = this.#entries.get(chatId);
			if (existing !== undefined && !existing.stopping) {
				existing.subscribers.push(subscriber);
				return this.#awaitReady(existing);
			}
			const stopping = this.#stopping.get(chatId);
			if (stopping !== undefined && stopping.stopPromise !== undefined) {
				if (pendingJoin === undefined) {
					pendingJoin = { subscriber };
					const joins = this.#pendingJoins.get(chatId) ?? [];
					joins.push(pendingJoin);
					this.#pendingJoins.set(chatId, joins);
				}
				await stopping.stopPromise;
				const joins = this.#pendingJoins.get(chatId) ?? [];
				const index = joins.indexOf(pendingJoin);
				// release removed the join: a gone socket must not resurrect as a subscriber.
				if (index < 0) throw new Error(`shared chat watch ${chatId} acquire cancelled by release`);
				joins.splice(index, 1);
				if (joins.length === 0) this.#pendingJoins.delete(chatId);
				pendingJoin = undefined;
				continue;
			}
			return this.#create(chatId, subscriber);
		}
	}

	/**
	 * Remove one subscriber. Resolves immediately while others remain; at zero the entry is
	 * synchronously dropped from the map, generation-bumped (late callbacks are ignored) and
	 * its watch stopped — the returned promise settles with that stop and never rejects.
	 */
	async release(chatId: string, subscriber: Subscriber): Promise<void> {
		// Cancel a pending join first, unconditionally: while an earlier joiner is
		// creating the fresh entry, this subscriber may still be queued behind the
		// stop (not yet pushed onto the new entry), so checking only the live entry
		// would miss it and resurrect a gone socket as a phantom subscriber.
		const joins = this.#pendingJoins.get(chatId);
		if (joins !== undefined) {
			const joinIndex = joins.findIndex((join) => join.subscriber === subscriber);
			if (joinIndex >= 0) joins.splice(joinIndex, 1);
			if (joins.length === 0) this.#pendingJoins.delete(chatId);
		}
		const entry = this.#entries.get(chatId);
		if (entry !== undefined) {
			const index = entry.subscribers.indexOf(subscriber);
			if (index >= 0) entry.subscribers.splice(index, 1);
			if (entry.subscribers.length > 0) return;
			return this.#beginStop(entry);
		}
	}

	/** Stop every watch (server shutdown). Never rejects. */
	async stopAll(): Promise<void> {
		// Loop until nothing is live or stopping: a joiner queued behind a stop can
		// create a fresh entry while earlier stops are still settling, and shutdown
		// must not resolve while that watch is left running.
		for (;;) {
			const live = [...this.#entries.values()];
			const stopping = [...this.#stopping.values()];
			if (live.length === 0 && stopping.length === 0) return;
			const stops = new Set<Promise<void>>();
			for (const entry of live) stops.add(this.#beginStop(entry));
			for (const entry of stopping) stops.add(this.#stopHandle(entry));
			await Promise.all([...stops]);
		}
	}

	// Creator path: insert synchronously, before any await or deps call, so a concurrent
	// acquire (even one made re-entrantly from inside deps.start) single-flights onto it.
	#create(chatId: string, subscriber: Subscriber): Promise<SharedChatEntry<Value>> {
		const entry = new ChatWatchEntry<Value, Subscriber>(chatId);
		entry.subscribers.push(subscriber);
		this.#entries.set(chatId, entry);
		const generation = entry.generation;
		let handle: SharedWatchHandle<Value>;
		try {
			handle = this.#deps.start(chatId, (value) => this.#onValue(entry, generation, value));
		} catch (error) {
			// A synchronous throw is treated exactly like a rejected start().
			this.#failStart(chatId, entry, error);
			return this.#awaitReady(entry);
		}
		entry.handle = handle;
		if (entry.stopping) {
			// Released (or stopAll) re-entrantly from inside deps.start, before the handle
			// existed: #beginStop could not stop it. Never start it; stop it now through
			// the same memoized path so no live watch leaks.
			this.#stopHandle(entry);
			this.#settleReadyOk(entry);
			return this.#awaitReady(entry);
		}
		let startResult: Promise<void> | void;
		try {
			startResult = handle.start();
		} catch (error) {
			this.#failStart(chatId, entry, error);
			return this.#awaitReady(entry);
		}
		void Promise.resolve(startResult).then(
			() => this.#settleReadyOk(entry),
			(error: unknown) => this.#failStart(chatId, entry, error)
		);
		return this.#awaitReady(entry);
	}

	#awaitReady(entry: ChatWatchEntry<Value, Subscriber>): Promise<SharedChatEntry<Value>> {
		return entry.ready.then(() => {
			// The entry may have been released/stopped while start was pending: handing a
			// dead entry to the caller would resurrect a released socket. Reject instead;
			// callers (socket gone / shutting down) treat acquire rejection as not joined.
			if (this.#entries.get(entry.chatId) !== entry) {
				throw new Error(`shared chat watch ${entry.chatId} was released before it started`);
			}
			return entry;
		});
	}

	#settleReadyOk(entry: ChatWatchEntry<Value, Subscriber>): void {
		if (entry.readySettled) return;
		entry.readySettled = true;
		entry.readyResolve?.();
	}

	#failStart(chatId: string, entry: ChatWatchEntry<Value, Subscriber>, error: unknown): void {
		if (entry.readySettled) return;
		entry.readySettled = true;
		// Drop any coalesced pending flush defensively (updates normally only arrive after
		// start succeeds, but a callback can race the failure): never flush a dead entry.
		this.#dropPending(entry);
		this.#reportError(chatId, error);
		if (this.#entries.get(chatId) === entry) this.#entries.delete(chatId);
		entry.readyReject?.(error);
		// A stop deferred while no handle existed will never get one now: settle it.
		// But if handle.stop was already invoked, its own settlement settles the stop;
		// resolving here would let a queued joiner start a second watch overlapping
		// the dying one whose stop is still pending.
		if (!entry.stopInvoked) {
			entry.stopResolve?.();
			entry.stopResolve = undefined;
		}
	}

	#onValue(entry: ChatWatchEntry<Value, Subscriber>, generation: number, value: Value): void {
		if (entry.stopping || generation !== entry.generation) return;
		if (this.#entries.get(entry.chatId) !== entry) return;
		// Always recorded synchronously first, coalescing or not: getValue()/currentDocs()
		// on a joining socket therefore always see the latest value, pending or not.
		entry.hasValue = true;
		entry.lastValue = value;
		if (this.#coalesceMs <= 0) {
			// Default path: exactly today's immediate build->deliver->drain.
			this.#flush(entry, value);
			return;
		}
		const now = this.#now();
		if (now - entry.lastFlushAt >= this.#coalesceMs) {
			// Leading flush. Any held pending is superseded by this newest value, so drop
			// it and its timer before flushing (a lingering timer would re-flush stale).
			this.#dropPending(entry);
			this.#flush(entry, value, now);
			return;
		}
		// Inside the window: hold only the latest pending and arm ONE timer for
		// lastFlush+coalesceMs. Later updates overwrite pending, never resetting it.
		entry.pendingValue = value;
		entry.hasPending = true;
		if (entry.timerArmed) return;
		const delay = Math.max(0, entry.lastFlushAt + this.#coalesceMs - now);
		const timerGeneration = generation;
		try {
			entry.timerHandle = this.#setTimer(() => this.#onCoalesceTimer(entry, timerGeneration), delay);
		} catch (error) {
			// Arming failed: stay disarmed (a later update re-arms) and report, rather
			// than throwing out of the watch callback.
			this.#reportError(entry.chatId, error);
			return;
		}
		entry.timerArmed = true;
	}

	// Window-end timer: recheck currency before flushing, exactly as #onValue does —
	// a stale timer (stopped, generation-bumped, or no longer the map's entry) drops its
	// pending silently instead of building for nobody.
	#onCoalesceTimer(entry: ChatWatchEntry<Value, Subscriber>, generation: number): void {
		entry.timerArmed = false;
		entry.timerHandle = undefined;
		if (
			entry.stopping ||
			generation !== entry.generation ||
			this.#entries.get(entry.chatId) !== entry ||
			!entry.hasPending
		) {
			entry.hasPending = false;
			entry.pendingValue = undefined;
			return;
		}
		const value = entry.pendingValue as Value;
		// Pending is cleared before build, so a re-entrant update during build/deliver/
		// drain starts a fresh pending instead of being clobbered afterwards.
		entry.hasPending = false;
		entry.pendingValue = undefined;
		this.#flush(entry, value, this.#now());
	}

	// Cancel the armed coalescing timer (if any) and drop held pending. Never flushes.
	#dropPending(entry: ChatWatchEntry<Value, Subscriber>): void {
		if (entry.timerArmed) {
			entry.timerArmed = false;
			const handle = entry.timerHandle;
			entry.timerHandle = undefined;
			if (handle !== undefined) this.#clearTimer(handle);
		}
		entry.hasPending = false;
		entry.pendingValue = undefined;
	}

	// Today's exact flush sequence (build try/onError, deliver try/onError, drainOnce),
	// extracted so coalesceMs=0 is the same code path. flushAt is set at flush START when
	// supplied: a build throw still consumes the slot, preventing error hammering — the
	// next update inside the window simply re-arms a timer and recovers at window end.
	#flush(entry: ChatWatchEntry<Value, Subscriber>, value: Value, flushAt?: number): void {
		if (flushAt !== undefined) entry.lastFlushAt = flushAt;
		let text: string;
		try {
			text = this.#deps.buildText(entry.chatId, value);
		} catch (error) {
			this.#reportError(entry.chatId, error);
			return;
		}
		try {
			this.#deps.deliver(entry.chatId, text, [...entry.subscribers]);
		} catch (error) {
			this.#reportError(entry.chatId, error);
		}
		this.#drainOnce(entry, value);
	}

	#drainOnce(entry: ChatWatchEntry<Value, Subscriber>, value: Value): void {
		const chatId = entry.chatId;
		// Per-chat (not per-entry): a fresh generation must not drain while the previous
		// generation drain is still pending; at most once at a time means per chat.
		if (entry.stopping) return;
		if (this.#draining.has(chatId)) {
			// Remember the latest mid-drain value; finish() below re-drains it on settle.
			this.#drainPending.set(chatId, { entry, value });
			return;
		}
		this.#draining.add(chatId);
		const finish = (): void => {
			this.#draining.delete(chatId);
			const pending = this.#drainPending.get(chatId);
			if (pending === undefined) return;
			this.#drainPending.delete(chatId);
			if (pending.entry.stopping || this.#entries.get(chatId) !== pending.entry) return;
			this.#drainOnce(pending.entry, pending.value);
		};
		let result: void | Promise<void>;
		try {
			result = this.#deps.drain(chatId, value);
		} catch (error) {
			finish();
			this.#reportError(chatId, error);
			return;
		}
		let isThenable = false;
		try {
			const thenable: unknown = result;
			isThenable =
				thenable !== null &&
				(typeof thenable === "object" || typeof thenable === "function") &&
				typeof (thenable as Promise<void>).then === "function";
		} catch (error) {
			// A thenable whose then getter throws must not leak the draining marker.
			finish();
			this.#reportError(chatId, error);
			return;
		}
		if (isThenable) {
			void Promise.resolve(result as Promise<void>).then(
				() => {
					finish();
				},
				(error: unknown) => {
					finish();
					this.#reportError(chatId, error);
				}
			);
			return;
		}
		finish();
	}

	// Idempotent: delete from the live map, mark stopping and bump the generation (so queued
	// callbacks from the dying watch are dropped), then stop the handle exactly once. The
	// returned promise never rejects; failures go to onError.
	#beginStop(entry: ChatWatchEntry<Value, Subscriber>): Promise<void> {
		if (entry.stopPromise !== undefined) return entry.stopPromise;
		// Drop (never flush) any coalesced pending: at zero subscribers / shutdown there
		// is nobody to deliver to, and the timer must not fire a build afterwards.
		this.#dropPending(entry);
		const drainPending = this.#drainPending.get(entry.chatId);
		if (drainPending?.entry === entry) this.#drainPending.delete(entry.chatId);
		if (this.#entries.get(entry.chatId) === entry) this.#entries.delete(entry.chatId);
		entry.stopping = true;
		entry.generation += 1;
		this.#stopping.set(entry.chatId, entry);
		return this.#stopHandle(entry);
	}

	// Invoke handle.stop exactly once and settle entry.stopPromise with it. If the
	// handle does not exist yet (stop began re-entrantly inside deps.start), the stop
	// promise stays pending until #create either supplies the handle (its stopping
	// branch calls this again) or #failStart settles it: joiners waiting on the stop
	// never hang on a handle-less entry, and no started watch is ever left unstopped.
	#stopHandle(entry: ChatWatchEntry<Value, Subscriber>): Promise<void> {
		if (entry.stopPromise === undefined) {
			entry.stopPromise = new Promise<void>((resolve) => {
				entry.stopResolve = () => resolve(undefined);
			});
			const stopPromise = entry.stopPromise;
			stopPromise.then(() => {
				if (this.#stopping.get(entry.chatId) === entry) this.#stopping.delete(entry.chatId);
			});
		}
		if (entry.stopInvoked || entry.handle === undefined) return entry.stopPromise;
		entry.stopInvoked = true;
		const settle = (): void => {
			entry.stopResolve?.();
			entry.stopResolve = undefined;
		};
		let result: Promise<void> | void = undefined;
		try {
			result = entry.handle.stop();
		} catch (error) {
			this.#reportError(entry.chatId, error);
			settle();
			return entry.stopPromise;
		}
		void Promise.resolve(result).then(
			() => settle(),
			(error: unknown) => {
				this.#reportError(entry.chatId, error);
				settle();
			}
		);
		return entry.stopPromise;
	}

	#reportError(chatId: string, error: unknown): void {
		try {
			this.#deps.onError?.(chatId, error);
		} catch {
			// onError is an observer; its own failure must never break the registry.
		}
	}
}

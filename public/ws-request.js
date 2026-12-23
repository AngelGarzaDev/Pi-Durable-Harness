// Arch F PR3-5: promise-based WS requests over the correlation ids sendMsg stamps
// (PR3-2). Pure helper with the transport injected, so tests can load this file
// without a browser. request() resolves with the direct reply carrying the same
// requestId (any ServerMessage type; the global handler in app.js still routes
// every reply, so panels only await completion), rejects on a {type:"result",
// ok:false} reply, after the timeout, when the socket closes (rejectAll), or
// when the transport throws. Replies without a
// recognised id settle nothing.

/** @typedef {Record<string, unknown>} WireMessage */
/** @typedef {{ resolve: (msg: WireMessage) => void, reject: (err: unknown) => void, timer: ReturnType<typeof setTimeout> }} PendingRequest */
/** @typedef {(data: string) => void} SendRaw */
/** @typedef {() => string} MakeId */

export const REQUEST_TIMEOUT_MS = 30000;

/**
 * @param {SendRaw} sendRaw sends one serialized frame (app.js passes ws.send bound to the live socket)
 * @param {MakeId} makeId generates the correlation id stamped on each request
 * @param {number} [timeoutMs] rejection delay when no stamped reply arrives
 * @returns {{ request: (obj: WireMessage) => Promise<WireMessage>, settle: (msg: WireMessage) => boolean, consumeLate: (requestId: unknown) => boolean, rejectAll: (reason: unknown) => void, pendingCount: () => number }}
 */
export function createWsRequester(sendRaw, makeId, timeoutMs = REQUEST_TIMEOUT_MS) {
	/** @type {Map<string, PendingRequest>} */
	const pending = new Map();
	// Timed-out ids kept so a late reply can be consumed once (consumeLate) instead of
	// being routed as a fresh result/error and toasted a second time. FIFO-capped.
	/** @type {Map<string, number>} */
	const lateIds = new Map();

	/**
	 * @param {WireMessage} obj
	 * @returns {Promise<WireMessage>}
	 */
	function request(obj) {
		const suppliedId = obj.requestId;
		const requestId = typeof suppliedId === "string" && suppliedId.length >= 1 && suppliedId.length <= 128 ? suppliedId : makeId();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				pending.delete(requestId);
				lateIds.set(requestId, Date.now());
				if (lateIds.size > 100) { const oldest = lateIds.keys().next().value; if (oldest !== undefined) lateIds.delete(oldest); }
				reject(new Error(`No reply to "${String(obj.type)}" within ${Math.round(timeoutMs / 1000)}s.`));
			}, timeoutMs);
			pending.set(requestId, { resolve, reject, timer });
			try {
				sendRaw(JSON.stringify({ ...obj, requestId }));
			} catch (error) {
				pending.delete(requestId);
				clearTimeout(timer);
				reject(error);
			}
		});
	}

	/**
	 * @param {WireMessage} msg
	 * @returns {boolean} whether a pending request was settled
	 */
	function settle(msg) {
		const requestId = msg?.requestId;
		if (typeof requestId !== "string") return false;
		const entry = pending.get(requestId);
		if (!entry) return false;
		pending.delete(requestId);
		clearTimeout(entry.timer);
		// Server-side failures are tagged serverReported: app.js's global result/error handler
		// already toasts those, so panel catch handlers must not report them a second time.
		// Only a non-empty server error counts as reported: the global handler toasts only
		// when errText is present, so an empty-error failure tagged here would vanish;
		// untagged, panel catches surface "Request failed." instead. Transport failures
		// (timeout, socket close, sender throw) stay untagged.
		if (msg.type === "result" && msg.ok === false) {
			const errorText = typeof msg.error === "string" && msg.error ? msg.error : null;
			entry.reject(Object.assign(new Error(errorText ?? "Request failed."), errorText ? { serverReported: true } : {}));
		}
		else entry.resolve(msg);
		return true;
	}

	/**
	 * @param {unknown} requestId
	 * @returns {boolean} whether this id was a timed-out request whose late reply should be consumed (once) rather than routed again
	 */
	function consumeLate(requestId) {
		if (typeof requestId !== "string") return false;
		return lateIds.delete(requestId);
	}

	/** @param {unknown} reason */
	function rejectAll(reason) {
		for (const entry of pending.values()) {
			clearTimeout(entry.timer);
			entry.reject(reason);
		}
		pending.clear();
	}

	return { request, settle, consumeLate, rejectAll, pendingCount: () => pending.size };
}

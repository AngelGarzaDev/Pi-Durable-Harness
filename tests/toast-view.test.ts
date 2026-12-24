// Toast view (PR1-1): show/hide a transient pill through a fake root and fake timers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOAST_MS, normalizeMessage, createToastView } from "../public/views/toast-view.js";

function fakeToast() {
	const root = { textContent: "", dataset: {} as Record<string, string>, hidden: true };
	const calls: { id: number; cb: () => void; ms: number }[] = [];
	const cleared: number[] = [];
	let nextId = 0;
	const timers = {
		setTimeout(cb: () => void, ms: number) {
			const id = ++nextId;
			calls.push({ id, cb, ms });
			return id;
		},
		clearTimeout(id: number) {
			cleared.push(id);
		},
	};
	return { root, calls, cleared, view: createToastView(root, timers) };
}

function fakeToastWithAnnouncers() {
	const root = { textContent: "", dataset: {} as Record<string, string>, hidden: true };
	const politeEl = { textContent: "" };
	const alertEl = { textContent: "" };
	const calls: { id: number; cb: () => void; ms: number }[] = [];
	const cleared: number[] = [];
	let nextId = 0;
	const timers = {
		setTimeout(cb: () => void, ms: number) {
			const id = ++nextId;
			calls.push({ id, cb, ms });
			return id;
		},
		clearTimeout(id: number) {
			cleared.push(id);
		},
	};
	return { root, politeEl, alertEl, calls, cleared, view: createToastView(root, timers, { politeEl, alertEl }) };
}

test("TOAST_MS durations are per tone", () => {
	assert.deepEqual(TOAST_MS, { info: 4000, ok: 4000, warn: 8000, error: Infinity });
});

test("normalizeMessage trims, keeps a known tone, and defaults unknown tones to info", () => {
	assert.deepEqual(normalizeMessage("  hello  ", "warn"), { text: "hello", tone: "warn" });
	assert.deepEqual(normalizeMessage("hello"), { text: "hello", tone: "info" });
	assert.deepEqual(normalizeMessage("hello", "bogus"), { text: "hello", tone: "info" });
	assert.deepEqual(normalizeMessage("hello", "toString"), { text: "hello", tone: "info" });
});

test("normalizeMessage returns null for non-string or empty text", () => {
	assert.equal(normalizeMessage(""), null);
	assert.equal(normalizeMessage("   "), null);
	assert.equal(normalizeMessage(undefined), null);
	assert.equal(normalizeMessage(null), null);
	assert.equal(normalizeMessage(42), null);
	assert.equal(normalizeMessage({}), null);
});

test("show sets text, tone and unhides, and arms the tone's timer", () => {
	const { root, calls, view } = fakeToast();
	view.show("  Saved.  ", "ok");
	assert.equal(root.textContent, "Saved.");
	assert.equal(root.dataset.tone, "ok");
	assert.equal(root.hidden, false);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].ms, TOAST_MS.ok);
});

test("show with an unknown tone uses info and its duration", () => {
	const { root, calls, view } = fakeToast();
	view.show("Heads up", "bogus");
	assert.equal(root.dataset.tone, "info");
	assert.equal(calls[0].ms, TOAST_MS.info);
});

test("per-tone durations are armed on show", () => {
	for (const [tone, ms] of Object.entries(TOAST_MS)) {
		const { calls, view } = fakeToast();
		view.show("msg", tone);
		if (Number.isFinite(ms)) {
			assert.equal(calls.length, 1, tone);
			assert.equal(calls[0].ms, ms, tone);
		} else {
			assert.equal(calls.length, 0, String(tone) + " arms no timer (VF1 sticky)");
		}
	}
});

test("a second show clears the first timer", () => {
	const { root, calls, cleared, view } = fakeToast();
	view.show("first", "info");
	view.show("second", "warn");
	assert.deepEqual(cleared, [calls[0].id]);
	assert.equal(root.textContent, "second");
	assert.equal(root.dataset.tone, "warn");
	assert.equal(calls.length, 2);
});

test("firing the callback hides and clears the text", () => {
	const { root, calls, view } = fakeToast();
	view.show("temporary", "warn");
	calls[0].cb();
	assert.equal(root.hidden, true);
	assert.equal(root.textContent, "");
});

test("empty or non-string show is a no-op", () => {
	const { root, calls, view } = fakeToast();
	view.show("");
	view.show("   ");
	view.show(undefined);
	view.show(42);
	assert.equal(root.hidden, true);
	assert.equal(root.textContent, "");
	assert.equal(calls.length, 0);
	// A no-op show must not disturb a visible toast either.
	view.show("visible", "info");
	view.show("");
	assert.equal(root.hidden, false);
	assert.equal(root.textContent, "visible");
	assert.equal(calls.length, 1);
});

test("a null root is a silent no-op (toast must never throw into an error path)", () => {
	const view = createToastView(null);
	assert.doesNotThrow(() => view.show("anything", "error"));
	assert.doesNotThrow(() => view.hide());
});

test("show after the timer fired re-arms and shows again", () => {
	const { root, calls, view } = fakeToast();
	view.show("first", "info");
	calls[0].cb();
	view.show("second", "ok");
	assert.equal(root.hidden, false);
	assert.equal(root.textContent, "second");
	assert.equal(calls.length, 2);
});

test("hide clears the timer, hides and clears the text", () => {
	const { root, calls, cleared, view } = fakeToast();
	view.show("bye", "info");
	view.hide();
	assert.deepEqual(cleared, [calls[0].id]);
	assert.equal(root.hidden, true);
	assert.equal(root.textContent, "");
});

test("PR8-3 with opts, an error toast routes to alertEl while the pill carries the visible text", () => {
	const { root, politeEl, alertEl, calls, view } = fakeToastWithAnnouncers();
	view.show("Boom", "error");
	assert.equal(alertEl.textContent, "Boom");
	assert.equal(politeEl.textContent, "");
	assert.equal(root.textContent, "Boom");
	assert.equal(root.dataset.tone, "error");
	assert.equal(root.hidden, false);
	assert.equal(calls.length, 0, "error toasts arm no timer (VF1 sticky)");
});

test("PR8-3 with opts, ok and info toasts route to politeEl", () => {
	const { politeEl, alertEl, view } = fakeToastWithAnnouncers();
	view.show("Saved.", "ok");
	assert.equal(politeEl.textContent, "Saved.");
	assert.equal(alertEl.textContent, "");
	view.show("Heads up", "info");
	assert.equal(politeEl.textContent, "Heads up");
	assert.equal(alertEl.textContent, "");
});

test("PR8-3 with opts, hide clears the pill and BOTH announcers", () => {
	const { root, politeEl, alertEl, view } = fakeToastWithAnnouncers();
	view.show("Boom", "error");
	view.show("Saved.", "ok");
	assert.equal(alertEl.textContent, "Boom", "stale assertive text is still seated before hide");
	assert.equal(politeEl.textContent, "Saved.");
	view.hide();
	assert.equal(root.hidden, true);
	assert.equal(root.textContent, "");
	assert.equal(politeEl.textContent, "");
	assert.equal(alertEl.textContent, "");
});

test("PR8-3 with opts, timer expiry clears the pill and both announcers", () => {
	const { root, politeEl, alertEl, calls, view } = fakeToastWithAnnouncers();
	view.show("Boom", "warn");
	calls[0].cb();
	assert.equal(root.hidden, true);
	assert.equal(root.textContent, "");
	assert.equal(politeEl.textContent, "");
	assert.equal(alertEl.textContent, "");
});

test("PR8-3 without opts, behaviour is unchanged: the root pill itself announces", () => {
	const { root, view } = fakeToast();
	view.show("Boom", "error");
	assert.equal(root.textContent, "Boom");
	assert.equal(root.dataset.tone, "error");
	assert.equal(root.hidden, false);
	view.hide();
	assert.equal(root.hidden, true);
	assert.equal(root.textContent, "");
});

test("default timers call the globals as globals (brand-checked fakes, no injected timers)", () => {
	const realSetTimeout = globalThis.setTimeout;
	const realClearTimeout = globalThis.clearTimeout;
	const calls: { id: number; cb: () => void; ms: number }[] = [];
	const cleared: number[] = [];
	const setReceivers: unknown[] = [];
	const clearReceivers: unknown[] = [];
	let nextId = 0;
	(globalThis as any).setTimeout = function (this: unknown, cb: () => void, ms: number) {
		setReceivers.push(this);
		assert.equal(this, globalThis);
		const id = ++nextId;
		calls.push({ id, cb, ms });
		return id;
	};
	(globalThis as any).clearTimeout = function (this: unknown, id: number) {
		clearReceivers.push(this);
		assert.equal(this, globalThis);
		cleared.push(id);
	};
	try {
		const root = { textContent: "", dataset: {} as Record<string, string>, hidden: true };
		const view = createToastView(root, undefined);
		view.show("Boom", "warn");
		assert.equal(calls.length, 1);
		assert.equal(calls[0].ms, TOAST_MS.warn);
		assert.equal(root.hidden, false);
		assert.equal(root.textContent, "Boom");
		calls[0].cb();
		assert.equal(root.hidden, true);
		assert.equal(root.textContent, "");
		view.show("Sticky", "error");
		assert.equal(calls.length, 1, "error arms no timer (VF1 sticky)");
		assert.equal(root.hidden, false);
		assert.equal(root.textContent, "Sticky");
		view.hide();
		assert.equal(root.hidden, true);
		assert.equal(root.textContent, "");
		view.show("Again", "warn");
		assert.equal(calls.length, 2);
		assert.equal(calls[1].ms, TOAST_MS.warn);
		assert.equal(root.hidden, false);
		view.hide();
		assert.deepEqual(cleared, [calls[1].id]);
		assert.equal(root.hidden, true);
		assert.equal(root.textContent, "");
		assert.ok(setReceivers.length > 0 && setReceivers.every((receiver) => receiver === globalThis));
		assert.ok(clearReceivers.length > 0 && clearReceivers.every((receiver) => receiver === globalThis));
	} finally {
		(globalThis as any).setTimeout = realSetTimeout;
		(globalThis as any).clearTimeout = realClearTimeout;
	}
});

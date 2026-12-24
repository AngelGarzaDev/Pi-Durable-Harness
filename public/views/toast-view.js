// Toast messages (PR1-1): a bottom-centre pill for transient notifications and errors. Pure-ish
// helper driven through a tiny element surface (textContent/dataset/hidden), so tests can load
// this file with a fake root and fake timers — no browser, no jsdom. Info/ok/warn auto-hide;
// error toasts never expire on a timer (Infinity, VF1) — the next show()/hide() replaces them,
// so an error cannot vanish unread.

export const TOAST_MS = { info: 4000, ok: 4000, warn: 8000, error: Infinity };

const TONES = new Set(Object.keys(TOAST_MS));

/** Normalise a toast message: trimmed text, missing/unknown tone -> "info". Null for a non-string or empty text. */
export function normalizeMessage(text, tone) {
	if (typeof text !== "string") return null;
	const trimmed = text.trim();
	if (!trimmed) return null;
	return { text: trimmed, tone: TONES.has(tone) ? tone : "info" };
}

/** Bind a toast view to `root` (an element with textContent/dataset/hidden). Timers are injectable for tests.
 *  opts {politeEl, alertEl} (PR8-3): when given, the visible pill stays aria-hidden and the message is
 *  announced through politeEl (role=status) for every tone except "error", which routes to alertEl
 *  (role=alert). Without opts the announcers fall back to root, preserving the pre-PR8-3 behaviour. */
export function createToastView(root, timers = { setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms), clearTimeout: (id) => globalThis.clearTimeout(id) }, opts) { // PR7-6 checkJs: two-arg wrapper (spread into the platform timers does not typecheck)
	// A toast is best-effort UI: with no root element it must never throw into whatever error path called it.
	if (!root) return { show() {}, hide() {} };
	const politeEl = opts?.politeEl || root;
	const alertEl = opts?.alertEl || root;
	let timer = null;
	function clearTimer() {
		if (timer !== null) {
			timers.clearTimeout(timer);
			timer = null;
		}
	}
	function clearAnnouncers() {
		politeEl.textContent = "";
		alertEl.textContent = "";
	}
	function hide() {
		clearTimer();
		root.hidden = true;
		root.textContent = "";
		clearAnnouncers();
	}
	function show(text, tone) {
		const message = normalizeMessage(text, tone);
		if (!message) return;
		clearTimer();
		root.textContent = message.text;
		root.dataset.tone = message.tone;
		root.hidden = false;
		(message.tone === "error" ? alertEl : politeEl).textContent = message.text;
		const ms = TOAST_MS[message.tone];
		if (Number.isFinite(ms)) {
			timer = timers.setTimeout(() => {
				timer = null;
				hide();
			}, ms);
		}
	}
	return { show, hide };
}

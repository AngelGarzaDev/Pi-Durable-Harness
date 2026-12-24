// Transcript auto-scroll rule (public/scroll-follow.js). While Claude answers, the transcript follows the newest text
// until the person scrolls up. It follows again once they scroll back to the bottom, send a message, or open a chat.
// Load-earlier paging (PLAN LE2) lives here too: near the top of the transcript the
// caller fetches the page before the oldest held entry (the watch window alone
// never reaches the beginning of a long conversation) and anchors the scroll
// position by the height the prepended page added.
// Pure helpers so the rule can be unit-tested.

export const FOLLOW_SLACK = 40; // px from the bottom that still counts as "at the bottom"

export function isAtBottom({ scrollTop, clientHeight, scrollHeight }) {
	return scrollHeight - scrollTop - clientHeight <= FOLLOW_SLACK;
}

// The follow flag after a scroll. A scrollTop smaller than the last one seen is the person scrolling up, so
// following stops — checked BEFORE the bottom slack: the first pixels of retreat from the bottom are still
// upward intent, and letting the slack win meant a reader could never register the retreat while live renders
// kept re-pinning the transcript to the bottom (SCROLL-UP-FIX, owner bug 2026-12-23). Reaching the bottom
// (scrolling down into the slack) resumes following. Content growing does not move scrollTop, so it never
// counts as scrolling up.
export function followAfterScroll(follow, { lastTop, scrollTop, clientHeight, scrollHeight }) {
	if (scrollTop < lastTop) return false;
	if (isAtBottom({ scrollTop, clientHeight, scrollHeight })) return true;
	return follow;
}

// The follow flag after a layout change that fires no scroll event (window resize, a
// <details> block expanding/collapsing): content can grow or shrink under a stationary
// scrollTop, so a reader the resize just landed at the bottom resumes following, and
// nothing else changes — in particular a resize must never stop following.
export function followAfterResize(follow, { scrollTop, clientHeight, scrollHeight }) {
	if (isAtBottom({ scrollTop, clientHeight, scrollHeight })) return true;
	return follow;
}

export const EARLIER_LOAD_THRESHOLD = 240; // px from the top that triggers loading the earlier page

// True when the reader is near the top, earlier entries remain unfetched, no
// page load is already running, and there is an oldest held entry to page from.
export function shouldLoadEarlier({ scrollTop, hasEarlier, loading, oldestId }) {
	return Boolean(hasEarlier && !loading && oldestId !== undefined && oldestId !== null && Number.isFinite(scrollTop) && scrollTop <= EARLIER_LOAD_THRESHOLD);
}

// Scroll position after a page is prepended above the viewport: the old
// position plus the added height, so the same content stays under the reader.
export function anchoredScrollTop(scrollTop, addedHeight) {
	const top = Number.isFinite(scrollTop) ? scrollTop : 0;
	const added = Number.isFinite(addedHeight) ? Math.max(0, addedHeight) : 0;
	return Math.max(0, top + added);
}

// SCROLL-ON-SEND: pick which own-turn entry a pending anchor should land on.
// baselineId null means "the latest own turn" (chat opened mid-task); any other
// baseline means "the first own turn after it" (the entry this send created).
export function pickAnchorEntryId(entries, isOwnTurnEntry, baselineId) {
	if (!Array.isArray(entries)) return null;
	let lastOwn = null;
	let firstAfter = null;
	let seenBaseline = false;
	for (const e of entries) {
		if (!e || e.id === undefined || e.id === null) continue;
		if (!isOwnTurnEntry(e)) continue;
		lastOwn = e.id;
		if (baselineId !== null && baselineId !== undefined && String(e.id) === String(baselineId)) seenBaseline = true;
		else if (seenBaseline && firstAfter === null) firstAfter = e.id;
	}
	if (baselineId === null) return lastOwn;
	return firstAfter;
}

// Clamp an anchor target into the scrollable range.
export function anchorScrollTop(anchorTop, maxTop) {
	const top = Number.isFinite(anchorTop) ? anchorTop : 0;
	const max = Number.isFinite(maxTop) ? Math.max(0, maxTop) : 0;
	return Math.min(Math.max(0, top), max);
}

// Release the send anchor once what follows the anchor entry fills more than
// one viewport: from there the normal follow-to-bottom rule takes over.
export function anchorRelease({ scrollHeight, anchorBottom, clientHeight }) {
	if (!Number.isFinite(scrollHeight) || !Number.isFinite(anchorBottom) || !Number.isFinite(clientHeight)) return false;
	return scrollHeight - anchorBottom > clientHeight;
}

// True while the reader has not scrolled away from the anchored position
// (compared against the clamped target, so a sub-viewport transcript holds).
export function anchorStillHeld({ scrollTop, anchorTop, maxTop }) {
	if (!Number.isFinite(scrollTop)) return false;
	return Math.abs(scrollTop - anchorScrollTop(anchorTop, maxTop)) <= FOLLOW_SLACK;
}

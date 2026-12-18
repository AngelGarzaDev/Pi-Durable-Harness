// Transcript auto-scroll rule (public/scroll-follow.js). While Claude answers, the transcript follows the newest text
// until the person scrolls up. It follows again once they scroll back to the bottom, send a message, or open a chat.
// Pure helpers so the rule can be unit-tested.

export const FOLLOW_SLACK = 40; // px from the bottom that still counts as "at the bottom"

export function isAtBottom({ scrollTop, clientHeight, scrollHeight }) {
	return scrollHeight - scrollTop - clientHeight <= FOLLOW_SLACK;
}

// The follow flag after a scroll. Reaching the bottom resumes following. A scrollTop that is smaller than the last one
// seen is the person scrolling up, so following stops. Content growing does not move scrollTop, so it never counts.
export function followAfterScroll(follow, { lastTop, scrollTop, clientHeight, scrollHeight }) {
	if (isAtBottom({ scrollTop, clientHeight, scrollHeight })) return true;
	if (scrollTop < lastTop) return false;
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

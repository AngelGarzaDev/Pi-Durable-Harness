// WebSocket address for the page. An https page must use wss:// (browsers block ws:// there as mixed content),
// so the socket follows the page protocol. Pure, so it can be unit-tested.
export function wsUrl(loc) {
	const proto = loc.protocol === "https:" ? "wss:" : "ws:";
	return `${proto}//${loc.host}/ws`;
}

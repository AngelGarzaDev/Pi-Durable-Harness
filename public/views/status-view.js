// Connection status in the header. Pure helper, so tests can load this file without a browser.
// The header shows a coloured dot next to the status text; the colour comes from the state named here.

/** "ok" while connected, "error" on error, "off" for anything else (connecting, reconnecting, unknown states). */
export function statusState(state) {
	if (state === "ok" || state === "error") return state;
	return "off";
}

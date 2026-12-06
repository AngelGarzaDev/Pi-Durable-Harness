// Connection status in the header. Pure helper, so tests can load this file without a browser.
// The header shows a coloured dot next to the status text; the colour comes from the state named here.

/** "ok" while connected, "off" while connecting or reconnecting, "error" for anything else (the text is then an error message). */
export function statusState(text) {
	const t = String(text ?? "").trim().toLowerCase();
	if (t.startsWith("connected")) return "ok";
	if (t === "" || t.startsWith("connecting") || t.startsWith("disconnected")) return "off";
	return "error";
}

// Socket + sending (Arch F PR7-4): owns the WebSocket lifecycle, sendMsg (requestId stamping,
// PR3-2) and the wsRequester promise transport (PR3-5). The live socket itself stays in
// appState.ws (state.js) so readyState checks elsewhere keep reading the same slot; each
// send reads it fresh, so a reconnect takes over without touching call sites.
// app.js wires its handlers in via initApi: onMessage (handleMessage), onOpen (status light),
// onClose (app-state reset on a dead socket).
import { appState } from "./state.js";
import { createWsRequester } from "./ws-request.js";
import { wsUrl } from "./ws-url.js";

export function makeRequestId() {
	return typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : "req-" + ++appState.requestSeq;
}
export function sendMsg(obj) {
	// A send on a closing/dead socket throws InvalidStateError; during reconnect churn that
	// must not break the caller — the reconnect re-requests status on open anyway. readyState
	// 1 is OPEN (avoid the WebSocket global so this stays importable outside a browser). The
	// send itself is guarded too: a socket in CLOSING can reject the frame between the
	// readyState check and send(), and callers rely on `false` meaning "not sent, keep your input".
	if (appState.ws?.readyState !== 1) return false;
	const requestId = makeRequestId();
	try {
		appState.ws.send(JSON.stringify({ ...obj, requestId }));
	} catch {
		return false;
	}
	return true;
}
// Arch F PR3-5: promise-based requests for the opted-in panels (settings/secrets/
// portal/mcp/folders/schedules/voice-keys). The requester owns its pending map and
// settles from the same stamped replies; the global handler still routes every
// reply and surfaces errors, so panel call sites only await completion here.
export const wsRequester = createWsRequester((data) => { if (appState.ws?.readyState !== 1) throw new Error("socket not open"); appState.ws.send(data); }, makeRequestId);

/** @type {(e: MessageEvent) => void} */
let onMessage = () => {}; // PR7-6 checkJs: socket frames carry the event
let onOpen = () => {};
let onClose = () => {};
export function initApi(handlers) {
	onMessage = handlers.onMessage ?? onMessage;
	onOpen = handlers.onOpen ?? onOpen;
	onClose = handlers.onClose ?? onClose;
}

export function connect() {
	appState.ws = new WebSocket(wsUrl(location));
	appState.ws.onopen = () => {
		appState.retryMs = 1000;
		onOpen();
		sendMsg({ type: "build.status" });
		sendMsg({ type: "auth.status" });
		sendMsg({ type: "mcp.list" });
		sendMsg({ type: "secrets.list" });
		sendMsg({ type: "portal.status" });
		sendMsg({ type: "voice.status" });
		// Return to the chat that was open before the drop.
		if (appState.openId !== null) sendMsg({ type: "chat.open", conversationId: appState.openId });
	};
	appState.ws.onclose = () => {
		wsRequester.rejectAll(new Error("Connection closed.")); // PR3-5: pending promises reject: no reply can arrive on a dead socket; reconnect stamps fresh ids
		onClose();
		setTimeout(connect, appState.retryMs);
		appState.retryMs = Math.min(appState.retryMs * 2, 15000);
	};
	appState.ws.onmessage = (e) => onMessage(e);
}

// Arch F PR2-6: browser-facing error mapping, moved verbatim from src/server.ts
// so both the dispatch in src/ws/router.ts and the handlers that catch store
// errors (handlers-secrets.ts) share one implementation without an import cycle.
// publicError logs the full error under a reference id; the client sees only the id.
import { errorRef } from "../lib/guard.js";
import { PortalConfigError } from "../secrets/portal-keys.js";
import type { WsSession } from "./session.js";

/** Message for the browser. Config errors (PortalConfigError) are safe to show; anything else gets a generic reference. */
export function userMessage(error: unknown): string {
	if (error instanceof PortalConfigError) return error.message;
	return publicError(error);
}

export function publicError(error: unknown): string {
	const ref = errorRef();
	console.error(`error ${ref}:`, error);
	return `Something went wrong (ref ${ref}).`;
}

/** Context fields a unified result reply can carry (Arch F PR3-4). `kind` preserves the
 *  routing the deleted answer-result/push-result/delegate-cancel-result/api-key-error
 *  discriminants provided; taskId/key/conversationId are the old context echoes. */
export interface ResultFields {
	error?: string;
	kind?: "answer" | "push" | "delegate-cancel" | "api-key";
	taskId?: number;
	key?: string;
	conversationId?: number;
	reauth?: true;
	restoreText?: string;
	unlocked?: boolean;
}

/** Send a unified result reply (PR3-4): ok plus the caller's context fields. */
export function sendResult(socket: WsSession, ok: boolean, fields: ResultFields = {}): void {
	socket.send({ type: "result", ok, ...fields });
}

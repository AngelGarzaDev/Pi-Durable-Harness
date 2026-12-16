// Arch F PR2-6: browser-facing error mapping, moved verbatim from src/server.ts
// so both the dispatch in src/ws/router.ts and the handlers that catch store
// errors (handlers-secrets.ts) share one implementation without an import cycle.
// publicError logs the full error under a reference id; the client sees only the id.
import { errorRef } from "../guard.js";
import { PortalConfigError } from "../portal-keys.js";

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

// Arch F PR3-1: structural runtime validation for ClientMessage frames, run by
// dispatchWsMessage (src/ws/router.ts) after the legacy submit predicate and before
// the handler. The rule is strictness-mirroring: a frame is rejected ONLY where the
// handler would refuse that exact shape today with an error reply, and validate
// returns that handler's exact message string; everything handlers coerce or answer
// in their own reply shape (=== true reads, String()/Number() conversions, semantic
// check functions, find-match refusals) passes here untouched and stays handler
// business. Unknown extra fields are ignored. Known deviation (recorded in NOTES):
// validation precedes the handler, so a frame failing both a structural check here
// and a handler semantic check gets this message instead of the handler's first
// refusal; single-fault frames stay identical to pre-PR3-1 behavior.
import type { ClientMessage } from "../../shared/protocol.js";
import { checkTiming } from "../chats/schedule.js";
import { isThinkingLevel } from "../chats/settings.js";
import { BASE_URL_ERROR, checkCustomProviderDef } from "../providers/custom-providers.js";

// Returns the exact error message the handler would send for this malformed frame,
// or null when the frame is structurally acceptable to its handler.
export function validateClientMessage(msg: ClientMessage): string | null {
	switch (msg.type) {
		case "chat.queued-delete":
			return typeof msg.id !== "number" || !Number.isInteger(msg.id) || msg.id <= 0 ? "That queued message cannot be deleted." : null;
		case "chat.queued-steer-now":
			return typeof msg.id !== "number" || !Number.isInteger(msg.id) || msg.id <= 0 ? "That queued message cannot be steered now." : null;
		case "chat.earlier":
			return typeof msg.beforeEntryId !== "number" || !Number.isSafeInteger(msg.beforeEntryId) || msg.beforeEntryId <= 0 ? "That earlier page cannot be loaded." : null;
		case "enforcement.unlock":
			return msg.chatId !== undefined && (typeof msg.chatId !== "number" || !Number.isSafeInteger(msg.chatId) || msg.chatId <= 0) ? "Unknown chat." : null;
		case "settings.set":
			return typeof msg.contextLimit !== "number" || typeof msg.maxTurns !== "number" ? "Settings must be numbers." : null;
		case "settings.billion-context": {
			// P1b: a protection-only frame (no `on`) is valid; a frame with neither is refused as before.
			const hasProtection = msg.protectedTools !== undefined || msg.protectedLatestTools !== undefined || msg.compressKeepRecent !== undefined || msg.turnAligned !== undefined;
			if (msg.on === undefined && !hasProtection) return "Billion-context switch needs on: true or false.";
			if (msg.on !== undefined && typeof msg.on !== "boolean") return "Billion-context switch needs on: true or false.";
			if (msg.protectedTools !== undefined && (!Array.isArray(msg.protectedTools) || msg.protectedTools.some((v) => typeof v !== "string"))) return "protectedTools must be an array of tool names.";
			if (msg.protectedLatestTools !== undefined && (!Array.isArray(msg.protectedLatestTools) || msg.protectedLatestTools.some((v) => typeof v !== "string"))) return "protectedLatestTools must be an array of tool names.";
			if (msg.compressKeepRecent !== undefined && typeof msg.compressKeepRecent !== "number") return "compressKeepRecent must be a number.";
			if (msg.turnAligned !== undefined && typeof msg.turnAligned !== "boolean") return "turnAligned must be a boolean.";
			return null;
		}
		case "settings.delegates":
			return typeof msg.on !== "boolean" ? "Delegates switch needs on: true or false." : null;
		case "settings.thinking":
			return msg.level !== undefined && msg.level !== null && msg.level !== "" && !isThinkingLevel(msg.level) ? "Unknown thinking level." : null;
		case "schedule.add": {
			if (typeof msg.content !== "string" || !msg.content.trim()) return "Schedule prompt must not be empty.";
			if (!msg.timing) return "Schedule timing is missing.";
			return checkTiming(msg.timing) ?? null;
		}
		case "workspace.agents-save":
			return typeof msg.text !== "string" ? "AGENTS.md must be text." : null;
		case "mcp.add":
		case "mcp.update":
		case "mcp.test":
			return typeof msg.config !== "object" || msg.config === null || Array.isArray(msg.config) ? "config must be an object" : null;
		case "settings.github-pair":
			if (typeof msg.repo !== "string" || !msg.repo.trim()) return "Repo must not be empty.";
			return typeof msg.secret !== "string" || !msg.secret ? "Secret name must not be empty." : null;
		case "settings.github-unpair":
			return typeof msg.repo !== "string" || !msg.repo.trim() ? "Repo must not be empty." : null;
		case "github.test":
			if (typeof msg.repo !== "string" || !msg.repo.trim()) return "Repo must not be empty.";
			return typeof msg.token !== "string" || !msg.token ? "Token must not be empty." : null;
		case "providers.set": {
			const checked = checkCustomProviderDef(msg);
			return checked.ok ? null : checked.error;
		}
		case "providers.remove":
			return typeof msg.id !== "string" || !msg.id.trim() ? "Provider id must not be empty." : null;
		case "providers.test":
			return typeof msg.baseUrl !== "string" || !msg.baseUrl.trim() ? BASE_URL_ERROR : null;
		default:
			return null;
	}
}

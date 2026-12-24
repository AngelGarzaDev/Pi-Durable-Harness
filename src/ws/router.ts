// Arch F PR2-2: the WS route table (Partial over all ClientMessage types while the legacy
// if/else chain in src/server.ts still handles the unrouted types). Keys are quoted so the
// handleMessage in server.ts can be pinned against this table; a duplicate key would be a
// silent overwrite, pinned against in tests/protocol.test.ts (F3a).
// Arch F PR2-6: the table is now complete (all 65 types; 66 since PLAN LE1 added chat.earlier; 67 since PLAN MK2 added mcp.test; 70 since PLAN GP3 added settings.github-pair, settings.github-unpair and github.test; 68 since PLAN V0-2 moved voice.stt/voice.tts to the voice socket; 74 since PLAN PROV1 added providers.set, providers.remove and providers.test (born canonical, no legacy aliases); 75 since PLAN CHAT-REORDER added chat.order (born canonical, no legacy aliases); 76 since PLAN TOOL-LOSS added enforcement.unlock; 77 since PLAN CHAT-RENAME added chat.rename (born canonical, no legacy aliases)), the legacy chain in src/server.ts
// is deleted, and dispatchWsMessage below owns parse/lookup/error mapping. publicError and
// userMessage moved verbatim from src/server.ts into ./errors.ts (re-exported below) so
// handlers-secrets.ts can share them without an import cycle.
import { publicError, userMessage } from "./errors.js";
import type { ClientMessage, ServerMessage } from "../../shared/protocol.js";
import { handleAbort, handleDelete, handleEarlier, handleFork, handleList, handleNew, handleOpen, handleRename, handleQueuedDelete, handleQueuedDeliverNow, handleQueuedSteerNow, handleResync, handleSubmit } from "./handlers-chat.js";
import { handleApiKeyCreate, handleApiKeyRevoke, handleApiKeysGet, handleChatOrder, handleFolderDelete, handleFolderMove, handleFolderOrder, handleFolderPin, handleFolderRename, handleWorkspaceAgentsGet, handleWorkspaceAgentsSave, handleWorkspaceConfig, handleWorkspaceGet } from "./handlers-folders.js";
import { handleAnswer, handleDelegateCancel, handlePushAllowSet, handlePushDecide } from "./handlers-interactions.js";
import { handleScheduleAdd, handleScheduleDelete, handleScheduleRun, handleScheduleToggle, handleSchedules } from "./handlers-schedules.js";
import { handleBillionContext, handleChatInstructions, handleChatModel, handleDelegates, handleEnforcementUnlock, handleGitRemote, handleKeepGoing, handleReview, handleSettings, handleThinking } from "./handlers-settings.js";
import { handleAudioUrl, handleAuthClear, handleAuthSet, handleAuthStatus, handleBuildStatus, handleProvidersRemove, handleProvidersSet, handleProvidersTest, handleSearchKey, handleSearchKeyClear, handleSearchSet, handleVoiceStatus } from "./handlers-system.js";
import { handleMcpAdd, handleMcpList, handleMcpReconnect, handleMcpRemove, handleMcpTest, handleMcpUpdate, handlePortalHostAdd, handlePortalHostRemove, handlePortalKeygen, handlePortalScan, handlePortalStatus, handlePortalTest, handleGithubPair, handleGithubTest, handleGithubUnpair, handleSecretGrant, handleSecretsList, handleSecretsReauth, handleSecretsRemove, handleSecretsSet } from "./handlers-secrets.js";
import type { AppContext } from "../app-context.js";
import { validateClientMessage } from "./validate.js";
import type { WsHandler, WsSession } from "./session.js";

export const routes: Partial<{ [K in ClientMessage["type"]]: WsHandler<K> }> = {
	"chat.submit": handleSubmit,
	"chat.queued-delete": handleQueuedDelete,
	"chat.queued-steer-now": handleQueuedSteerNow,
	"chat.queued-deliver-now": handleQueuedDeliverNow,
	"chat.abort": handleAbort,
	"chat.fork": handleFork,
	"chat.new": handleNew,
	"chat.open": handleOpen,
	"chat.resync": handleResync,
	"chat.earlier": handleEarlier,
	"chat.delete": handleDelete,
	"chat.list": handleList,
	"chat.rename": handleRename,
	"schedule.list": handleSchedules,
	"schedule.add": handleScheduleAdd,
	"schedule.delete": handleScheduleDelete,
	"schedule.toggle": handleScheduleToggle,
	"schedule.run": handleScheduleRun,
	"settings.set": handleSettings,
	"settings.git-remote": handleGitRemote,
	"settings.github-pair": handleGithubPair,
	"settings.github-unpair": handleGithubUnpair,
	"settings.chat-instructions": handleChatInstructions,
	"settings.review": handleReview,
	"settings.billion-context": handleBillionContext,
	"settings.delegates": handleDelegates,
	"settings.chat-model": handleChatModel,
	"settings.thinking": handleThinking,
	"settings.keep-going": handleKeepGoing,
	"enforcement.unlock": handleEnforcementUnlock,
	"workspace.agents-get": handleWorkspaceAgentsGet,
	"workspace.agents-save": handleWorkspaceAgentsSave,
	"api-key.list": handleApiKeysGet,
	"api-key.create": handleApiKeyCreate,
	"api-key.revoke": handleApiKeyRevoke,
	"workspace.get": handleWorkspaceGet,
	"folder.order": handleFolderOrder,
	"chat.order": handleChatOrder,
	"folder.pin": handleFolderPin,
	"folder.move": handleFolderMove,
	"workspace.set-config": handleWorkspaceConfig,
	"folder.delete": handleFolderDelete,
	"folder.rename": handleFolderRename,
	"question.answer": handleAnswer,
	"delegate.cancel": handleDelegateCancel,
	"push.decide": handlePushDecide,
	"push.allow-set": handlePushAllowSet,
	"build.status": handleBuildStatus,
	"auth.status": handleAuthStatus,
	"auth.set": handleAuthSet,
	"auth.clear": handleAuthClear,
	"providers.set": handleProvidersSet,
	"providers.remove": handleProvidersRemove,
	"providers.test": handleProvidersTest,
	"audio.url": handleAudioUrl,
	"search.set": handleSearchSet,
	"search.key": handleSearchKey,
	"search.key-remove": handleSearchKeyClear,
	"voice.status": handleVoiceStatus,
	"secrets.list": handleSecretsList,
	"secrets.reauth": handleSecretsReauth,
	"secrets.set": handleSecretsSet,
	"secrets.remove": handleSecretsRemove,
	"secrets.grant": handleSecretGrant,
	"portal.status": handlePortalStatus,
	"portal.keygen": handlePortalKeygen,
	"portal.host-add": handlePortalHostAdd,
	"portal.host-remove": handlePortalHostRemove,
	"portal.scan": handlePortalScan,
	"portal.test": handlePortalTest,
	"mcp.list": handleMcpList,
	"mcp.add": handleMcpAdd,
	"mcp.update": handleMcpUpdate,
	"mcp.remove": handleMcpRemove,
	"mcp.reconnect": handleMcpReconnect,
	"mcp.test": handleMcpTest,
	"github.test": handleGithubTest,
};

// Arch F PR3-3: one-release inbound aliases (old name -> canonical). Written on one
// line deliberately: the F3a route-key regex scans router.ts line-anchored quoted keys,
// and this table must never be miscounted as routes. Replies always use current names.
export const legacyAliases: Readonly<Record<string, string>> = { "submit": "chat.submit", "queued-delete": "chat.queued-delete", "queued-steer-now": "chat.queued-steer-now", "queued-deliver-now": "chat.queued-deliver-now", "abort": "chat.abort", "fork": "chat.fork", "new": "chat.new", "open": "chat.open", "resync": "chat.resync", "earlier": "chat.earlier", "delete": "chat.delete", "list": "chat.list", "schedules": "schedule.list", "schedule-add": "schedule.add", "schedule-delete": "schedule.delete", "schedule-toggle": "schedule.toggle", "schedule-run": "schedule.run", "settings": "settings.set", "git-remote": "settings.git-remote", "chat-instructions": "settings.chat-instructions", "review": "settings.review", "billioncontext": "settings.billion-context", "delegates": "settings.delegates", "chatmodel": "settings.chat-model", "thinking": "settings.thinking", "keepgoing": "settings.keep-going", "api-keys-get": "api-key.list", "api-key-create": "api-key.create", "api-key-revoke": "api-key.revoke", "workspace-get": "workspace.get", "workspace-config": "workspace.set-config", "workspace-agents-get": "workspace.agents-get", "workspace-agents-save": "workspace.agents-save", "folder-pin": "folder.pin", "folder-move": "folder.move", "folder-order": "folder.order", "folder-delete": "folder.delete", "folder-rename": "folder.rename", "answer": "question.answer", "delegate-cancel": "delegate.cancel", "push-decide": "push.decide", "push-allow-set": "push.allow-set", "build-status": "build.status", "auth-status": "auth.status", "auth-set": "auth.set", "auth-clear": "auth.clear", "audio-url": "audio.url", "voice-status": "voice.status", "secrets-list": "secrets.list", "secrets-reauth": "secrets.reauth", "secrets-set": "secrets.set", "secrets-remove": "secrets.remove", "secret-grant": "secrets.grant", "portal-status": "portal.status", "portal-keygen": "portal.keygen", "portal-host-add": "portal.host-add", "portal-host-remove": "portal.host-remove", "portal-scan": "portal.scan", "portal-test": "portal.test", "mcp-list": "mcp.list", "mcp-add": "mcp.add", "mcp-update": "mcp.update", "mcp-remove": "mcp.remove", "mcp-reconnect": "mcp.reconnect", "mcp-test": "mcp.test", "github-pair": "settings.github-pair", "github-unpair": "settings.github-unpair", "github-test": "github.test" };

export { publicError, userMessage };

// Arch F PR3-2 + reviewer MED-2: direct replies echo a valid requestId regardless of
// type (success payloads included), so requesters and the sendMsg registry always
// drain; broadcasts/watch fan-out bypass the scoped socket and stay unstamped.
function stampReply(payload: ServerMessage, requestId: string | undefined): ServerMessage {
	return requestId !== undefined ? ({ ...payload, requestId } as ServerMessage) : payload;
}

// Arch F PR2-6: the whole socket dispatch, moved from handleMessage in src/server.ts.
// Parse failure answers "bad json"; a routed handler runs (an unusable submit keeps the
// legacy fallthrough); anything unrouted answers "unknown message"; a throwing
// handler answers publicError. (PR3-1..3 layered the plain-object gate, structural
// validation, legacy-alias normalization and requestId stamping on top of that move.)
export async function dispatchWsMessage(ctx: AppContext, socket: WsSession, raw: unknown): Promise<void> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(String(raw)) as unknown;
	} catch {
		socket.send({ type: "result", ok: false, error: "bad json" });
		return;
	}
	let requestId: string | undefined;
	try {
		// Arch F PR3-2: optional correlation id; only a string of 1..128 chars stamps.
		// Extracted before the gate below so a typeless object frame carrying a valid
		// requestId still gets its "unknown message" reply stamped (review fix).
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
			const rid = (parsed as { requestId?: unknown }).requestId;
			requestId = typeof rid === "string" && rid.length >= 1 && rid.length <= 128 ? rid : undefined;
		}
		// Arch F PR3-1: plain-object + string-discriminant gate before lookup (nulls,
		// arrays and primitives answer "unknown message"; nulls previously threw to publicError).
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== "string") {
			socket.send(stampReply({ type: "result", ok: false, error: "unknown message" }, requestId));
			return;
		}
		const msg = parsed as ClientMessage;
		// Own-property lookup only: a crafted type such as "constructor" must miss
		// (inherited Object.prototype members are not routes) -> "unknown message".
		// Arch F PR3-3: legacy inbound names normalize to canonical before lookup/validation
		// (one-release inbound aliases; replies always use current names).
		if (Object.prototype.hasOwnProperty.call(legacyAliases, msg.type)) (msg as { type: string }).type = legacyAliases[msg.type];
		const route = Object.prototype.hasOwnProperty.call(routes, msg.type) ? routes[msg.type] : undefined;
		// Submit keeps the legacy predicate exactly: only a string with non-whitespace
		// content is handled; anything else falls through to "unknown message".
		if (route && !(msg.type === "chat.submit" && !(typeof msg.content === "string" && msg.content.trim()))) {
			// Arch F PR3-1: structural validation; handlers keep semantic checks and coercions.
			const problem = validateClientMessage(msg);
			if (problem) {
				socket.send(stampReply({ type: "result", ok: false, error: problem }, requestId));
				return;
			}
			// Cast: `route` is the handler for msg.type (looked up by that key), but TS cannot
			// narrow a union of WsHandler<K> by the lookup, so widen to WsHandler over all
			// discriminants (Extract over the full union is ClientMessage itself).
			const handlerSocket: WsSession = requestId === undefined ? socket : Object.assign(Object.create(socket), {
				send: (payload: ServerMessage) => socket.send(stampReply(payload, requestId)),
			});
			await (route as WsHandler<ClientMessage["type"]>)(ctx, handlerSocket, msg);
			return;
		}
		socket.send(stampReply({ type: "result", ok: false, error: "unknown message" }, requestId));
	} catch (error) {
		socket.send(stampReply({ type: "result", ok: false, error: publicError(error) }, requestId));
	}
}

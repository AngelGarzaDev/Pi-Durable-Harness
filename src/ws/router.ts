// Arch F PR2-2: the WS route table (Partial over all ClientMessage types while the legacy
// if/else chain in src/server.ts still handles the unrouted types). Keys are quoted so the
// handleMessage in server.ts can be pinned against this table; a duplicate key would be a
// silent overwrite, pinned against in tests/protocol.test.ts (F3a).
// Arch F PR2-6: the table is now complete (all 64 types), the legacy chain in src/server.ts
// is deleted, and dispatchWsMessage below owns parse/lookup/error mapping. publicError and
// userMessage moved verbatim from src/server.ts into ./errors.ts (re-exported below) so
// handlers-secrets.ts can share them without an import cycle.
import { publicError, userMessage } from "./errors.js";
import type { ClientMessage, ServerMessage } from "../../shared/protocol.js";
import { handleAbort, handleDelete, handleFork, handleList, handleNew, handleOpen, handleQueuedDelete, handleQueuedDeliverNow, handleQueuedSteerNow, handleSubmit } from "./handlers-chat.js";
import { handleApiKeyCreate, handleApiKeyRevoke, handleApiKeysGet, handleFolderDelete, handleFolderMove, handleFolderOrder, handleFolderPin, handleFolderRename, handleWorkspaceAgentsGet, handleWorkspaceAgentsSave, handleWorkspaceConfig, handleWorkspaceGet } from "./handlers-folders.js";
import { handleAnswer, handleDelegateCancel, handlePushAllowSet, handlePushDecide } from "./handlers-interactions.js";
import { handleScheduleAdd, handleScheduleDelete, handleScheduleRun, handleScheduleToggle, handleSchedules } from "./handlers-schedules.js";
import { handleBillionContext, handleChatInstructions, handleChatModel, handleDelegates, handleGitRemote, handleKeepGoing, handleReview, handleSettings, handleThinking } from "./handlers-settings.js";
import { handleAudioUrl, handleAuthClear, handleAuthSet, handleAuthStatus, handleBuildStatus, handleVoiceStatus, handleVoiceStt, handleVoiceTts } from "./handlers-system.js";
import { handleMcpAdd, handleMcpList, handleMcpReconnect, handleMcpRemove, handleMcpUpdate, handlePortalHostAdd, handlePortalHostRemove, handlePortalKeygen, handlePortalScan, handlePortalStatus, handlePortalTest, handleSecretGrant, handleSecretsList, handleSecretsReauth, handleSecretsRemove, handleSecretsSet } from "./handlers-secrets.js";
import type { AppContext } from "../app-context.js";
import { validateClientMessage } from "./validate.js";
import type { WsHandler, WsSession } from "./session.js";

export const routes: Partial<{ [K in ClientMessage["type"]]: WsHandler<K> }> = {
	"submit": handleSubmit,
	"queued-delete": handleQueuedDelete,
	"queued-steer-now": handleQueuedSteerNow,
	"queued-deliver-now": handleQueuedDeliverNow,
	"abort": handleAbort,
	"fork": handleFork,
	"new": handleNew,
	"open": handleOpen,
	"delete": handleDelete,
	"list": handleList,
	"schedules": handleSchedules,
	"schedule-add": handleScheduleAdd,
	"schedule-delete": handleScheduleDelete,
	"schedule-toggle": handleScheduleToggle,
	"schedule-run": handleScheduleRun,
	"settings": handleSettings,
	"git-remote": handleGitRemote,
	"chat-instructions": handleChatInstructions,
	"review": handleReview,
	"billioncontext": handleBillionContext,
	"delegates": handleDelegates,
	"chatmodel": handleChatModel,
	"thinking": handleThinking,
	"keepgoing": handleKeepGoing,
	"workspace-agents-get": handleWorkspaceAgentsGet,
	"workspace-agents-save": handleWorkspaceAgentsSave,
	"api-keys-get": handleApiKeysGet,
	"api-key-create": handleApiKeyCreate,
	"api-key-revoke": handleApiKeyRevoke,
	"workspace-get": handleWorkspaceGet,
	"folder-order": handleFolderOrder,
	"folder-pin": handleFolderPin,
	"folder-move": handleFolderMove,
	"workspace-config": handleWorkspaceConfig,
	"folder-delete": handleFolderDelete,
	"folder-rename": handleFolderRename,
	"answer": handleAnswer,
	"delegate-cancel": handleDelegateCancel,
	"push-decide": handlePushDecide,
	"push-allow-set": handlePushAllowSet,
	"build-status": handleBuildStatus,
	"auth-status": handleAuthStatus,
	"auth-set": handleAuthSet,
	"auth-clear": handleAuthClear,
	"audio-url": handleAudioUrl,
	"voice-status": handleVoiceStatus,
	"voice-stt": handleVoiceStt,
	"voice-tts": handleVoiceTts,
	"secrets-list": handleSecretsList,
	"secrets-reauth": handleSecretsReauth,
	"secrets-set": handleSecretsSet,
	"secrets-remove": handleSecretsRemove,
	"secret-grant": handleSecretGrant,
	"portal-status": handlePortalStatus,
	"portal-keygen": handlePortalKeygen,
	"portal-host-add": handlePortalHostAdd,
	"portal-host-remove": handlePortalHostRemove,
	"portal-scan": handlePortalScan,
	"portal-test": handlePortalTest,
	"mcp-list": handleMcpList,
	"mcp-add": handleMcpAdd,
	"mcp-update": handleMcpUpdate,
	"mcp-remove": handleMcpRemove,
	"mcp-reconnect": handleMcpReconnect,
};

export { publicError, userMessage };

// Arch F PR3-2: direct replies of these variants echo a valid requestId; every other
// payload (broadcasts, watch fan-out, other reply types) passes through unstamped.
const stampedReplyTypes: ReadonlySet<string> = new Set(["error", "answer-result", "push-result", "delegate-cancel-result"]);

function stampReply(payload: ServerMessage, requestId: string | undefined): ServerMessage {
	return requestId !== undefined && stampedReplyTypes.has(payload.type) ? ({ ...payload, requestId } as ServerMessage) : payload;
}

// Arch F PR2-6: the whole socket dispatch, moved from handleMessage in src/server.ts.
// Parse failure answers "bad json"; a routed handler runs (an unusable submit keeps the
// legacy fallthrough); anything unrouted answers "unknown message"; a throwing
// handler answers publicError. Semantics byte-identical to the deleted server chain.
export async function dispatchWsMessage(ctx: AppContext, socket: WsSession, raw: unknown): Promise<void> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(String(raw)) as unknown;
	} catch {
		socket.send({ type: "error", message: "bad json" });
		return;
	}
	let requestId: string | undefined;
	try {
		// Arch F PR3-1: plain-object + string-discriminant gate before lookup (nulls,
		// arrays and primitives answer "unknown message"; nulls previously threw to publicError).
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== "string") {
			socket.send({ type: "error", message: "unknown message" });
			return;
		}
		const msg = parsed as ClientMessage;
		// Arch F PR3-2: optional correlation id; only a string of 1..128 chars stamps.
		requestId = typeof msg.requestId === "string" && msg.requestId.length >= 1 && msg.requestId.length <= 128 ? msg.requestId : undefined;
		// Own-property lookup only: a crafted type such as "constructor" must miss
		// (inherited Object.prototype members are not routes) -> "unknown message".
		const route = Object.prototype.hasOwnProperty.call(routes, msg.type) ? routes[msg.type] : undefined;
		// Submit keeps the legacy predicate exactly: only a string with non-whitespace
		// content is handled; anything else falls through to "unknown message".
		if (route && !(msg.type === "submit" && !(typeof msg.content === "string" && msg.content.trim()))) {
			// Arch F PR3-1: structural validation; handlers keep semantic checks and coercions.
			const problem = validateClientMessage(msg);
			if (problem) {
				socket.send(stampReply({ type: "error", message: problem }, requestId));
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
		socket.send(stampReply({ type: "error", message: "unknown message" }, requestId));
	} catch (error) {
		socket.send(stampReply({ type: "error", message: publicError(error) }, requestId));
	}
}

// Arch F PR2-2: the WS route table (Partial over all ClientMessage types while the legacy
// if/else chain in src/server.ts still handles the unrouted types). Keys are quoted so the
// handleMessage in server.ts can be pinned against this table; a duplicate key would be a
// silent overwrite, pinned against in tests/protocol.test.ts (F3a).
import type { ClientMessage } from "../../shared/protocol.js";
import { handleAbort, handleDelete, handleFork, handleList, handleNew, handleOpen, handleQueuedDelete, handleQueuedDeliverNow, handleQueuedSteerNow, handleSubmit } from "./handlers-chat.js";
import { handleApiKeyCreate, handleApiKeyRevoke, handleApiKeysGet, handleFolderDelete, handleFolderMove, handleFolderOrder, handleFolderPin, handleFolderRename, handleWorkspaceAgentsGet, handleWorkspaceAgentsSave, handleWorkspaceConfig, handleWorkspaceGet } from "./handlers-folders.js";
import { handleAnswer, handleDelegateCancel, handlePushAllowSet, handlePushDecide } from "./handlers-interactions.js";
import { handleScheduleAdd, handleScheduleDelete, handleScheduleRun, handleScheduleToggle, handleSchedules } from "./handlers-schedules.js";
import { handleBillionContext, handleChatInstructions, handleChatModel, handleDelegates, handleGitRemote, handleKeepGoing, handleReview, handleSettings, handleThinking } from "./handlers-settings.js";
import { handleAudioUrl, handleAuthClear, handleAuthSet, handleAuthStatus, handleBuildStatus, handleVoiceStatus, handleVoiceStt, handleVoiceTts } from "./handlers-system.js";
import type { WsHandler } from "./session.js";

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
};

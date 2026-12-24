// Arch F PR2-2: the per-connection session facade every WS handler receives (types only, zero
// runtime code and no import of src/server.ts). server.ts builds one WsSession per socket from
// its connection-closure locals (send/active/openChat/currentDocs) and its module helpers
// (applyChat/chatList/stampActivity/folderOf plus the runner/schedule helpers the chat-core
// handlers call), and passes it to the handlers in src/ws/handlers-*.ts. Field signatures are
// copied exactly from their src/server.ts declarations; `active` is a getter over the closure
// `let active` (no setter is needed: no moved handler assigns it, openChat owns the assignment).
// makeFolder/ensureAgentsFile/refreshFolder/removeSchedulesFor are the extra server-local
// helpers the moved chat-core bodies call, added here with their exact signatures (PR2-2).
// buildId (BUILD_ID in server.ts) is declared now for the build-status handler in PR2-5.
// Arch F PR2-3 adds the schedules/settings helpers the moved bodies call (broadcastSchedules,
// submitSchedulePrompt, applyToAll, applyFolder, settingsPayload, schedulesPayload,
// providerOfMsg, plus reauthed/refusal over the connection closure's reauthAt/
// reauthRefusal), and settingsFor/modelPayloadFor: the extra server-local helpers the
// chatmodel/thinking bodies call, added here with their exact signatures (their bodies
// stay in src/server.ts, never moved in this card).
import type { Conversation } from "@earendil-works/pi-durable";
import type { AgentsRead } from "../folders/agents-md.js";
import type { ClientMessage, ServerMessage } from "../../shared/protocol.js";
import type { AppContext } from "../app-context.js";
import type { ScheduleRecord } from "../chats/schedule.js";
import type { ChatSettings } from "../chats/settings.js";
import type { AttentionMap } from "../agent/working-watch.js";

export interface WsSession {
	send: (payload: ServerMessage) => void;
	active: Conversation;
	openChat: (conv: Conversation) => Promise<void>;
	// Arch E2: answer a client view-patch gap with a fresh full view to this socket only
	// (implemented in the server.ts connection closure, which owns buildViewPayload, the
	// shared watch entry and the per-socket patch baseline). No-op when not joined.
	resyncView: () => void;
	currentDocs: () => Record<string, unknown> | undefined;
	applyChat: (conv: Conversation, id: unknown, global?: ChatSettings) => Promise<void>;
	chatList: () => Promise<{ type: "chats"; chats: { id: number; title: string; parentId?: number; folder: string; working: string | null; updatedAt: number | null; failed: string | null }[]; granted: string[]; pinned: string[]; chatOrder: Record<string, number[]>; mainId: number; attention: AttentionMap }>;
	stampActivity: (id: string | number) => void;
	folderOf: (id: unknown) => string;
	buildId: string;
	makeFolder: (name: string) => Promise<boolean>;
	ensureAgentsFile: (name: string) => Promise<boolean>;
	refreshFolder: (folder: string) => Promise<string | undefined>;
	removeSchedulesFor: (chatIds: Set<string>) => void;
	broadcastSchedules: () => void;
	submitSchedulePrompt: (rec: ScheduleRecord, requestId: string) => Promise<string>;
	applyToAll: (next: ChatSettings) => Promise<void>;
	applyFolder: (folder: string) => Promise<void>;
	settingsPayload: () => ServerMessage;
	schedulesPayload: () => ServerMessage;
	providerOfMsg: (v: unknown) => string | undefined;
	reauthed: () => boolean;
	refusal: (what: string) => ServerMessage;
	settingsFor: (id: unknown, global?: ChatSettings, includeChatModel?: boolean) => ChatSettings & { warning?: string };
	modelPayloadFor: (id: unknown, eff: ChatSettings) => { provider: string; modelId: string; default: { provider: string; modelId: string } };
	// PR2-4 folder/workspace helpers the moved bodies call (exact server signatures;
	// knownFolders/pushAllowState/setFolderPushAllow/secretsReply are not called by
	// these bodies and stay server-side until their own tranches).
	chatRows: () => { id: number; title: string; parentId?: number; folder: string; working: string | null; updatedAt: number | null; failed: string | null }[];
	workspaceReply: (folder: string) => Promise<ServerMessage>;
	chatUsesFolder: (folder: string) => boolean;
	readAgents: (name: string) => Promise<AgentsRead>;
	writeAgents: (name: string, text: string) => Promise<boolean>;
	deleteFolderOnRunner: (name: string) => Promise<boolean>;
	renameFolderOnRunner: (name: string, newName: string) => Promise<boolean>;
	broadcastPushAllow: (folder: string, on: boolean) => void;
	// PR2-5 interactions/system helpers the moved bodies call (exact server signatures;
	// publicError stays server-local until PR2-6 moves it into router.ts; secretsReply
	// is not called by these bodies and lands with the PR2-6 secrets tranche).
	authPayload: () => Promise<ServerMessage>;
	voiceMessage: () => ServerMessage;
	effectiveFolderOf: (id: unknown) => string;
	pushAllowState: (id: unknown) => boolean;
	setFolderPushAllow: (folder: string, on: boolean) => void;
	broadcastToChat: (conversationId: string, payload: ServerMessage) => void;
	publicError: (error: unknown) => string;
	// PR2-6 secrets/portal/mcp helpers the moved bodies call. limitReauth/
	// succeededReauth/markReauthed encapsulate reauthLimiter + clientKey(req) +
	// the reauthAt stamp, which stay closure-local in src/server.ts.
	secretsReply: () => ServerMessage;
	limitReauth: () => number;
	succeededReauth: () => void;
	markReauthed: () => void;
	portalReply: (reauthed: boolean) => Promise<ServerMessage>;
	auditPortal: (dataDir: string, entry: Record<string, unknown>) => void;
	mcpReply: () => ServerMessage;
	mcpPath: string;
}

export type WsHandler<K extends ClientMessage["type"]> = (ctx: AppContext, socket: WsSession, msg: Extract<ClientMessage, { type: K }>) => Promise<void>;

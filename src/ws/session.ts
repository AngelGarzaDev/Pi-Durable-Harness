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
import type { Conversation } from "@earendil-works/pi-durable";
import type { ClientMessage, ServerMessage } from "../../shared/protocol.js";
import type { AppContext } from "../app-context.js";
import type { ChatSettings } from "../settings.js";
import type { AttentionMap } from "../working-watch.js";

export interface WsSession {
	send: (payload: ServerMessage) => void;
	active: Conversation;
	openChat: (conv: Conversation) => Promise<void>;
	currentDocs: () => Record<string, unknown> | undefined;
	applyChat: (conv: Conversation, id: unknown, global?: ChatSettings) => Promise<void>;
	chatList: () => Promise<{ type: "chats"; chats: { id: number; title: string; parentId?: number; folder: string; working: string | null; updatedAt: number | null; failed: string | null }[]; granted: string[]; pinned: string[]; mainId: number; attention: AttentionMap }>;
	stampActivity: (id: string | number) => void;
	folderOf: (id: unknown) => string;
	buildId: string;
	makeFolder: (name: string) => Promise<boolean>;
	ensureAgentsFile: (name: string) => Promise<boolean>;
	refreshFolder: (folder: string) => Promise<string | undefined>;
	removeSchedulesFor: (chatIds: Set<string>) => void;
}

export type WsHandler<K extends ClientMessage["type"]> = (ctx: AppContext, socket: WsSession, msg: Extract<ClientMessage, { type: K }>) => Promise<void>;

// Arch F5-2 (docs/agents/PLAN.md) — AppContext data fields (types only, no runtime values).
// OpenedAppContext is assembled in src/server.ts after openHarness + bootstrapPostHarness:
// pre-harness fields (constructed before openHarness by bootstrapPreHarness), opened-harness
// fields (Awaited<ReturnType<typeof openHarness>> below) and post-harness fields
// (bootstrapPostHarness in src/bootstrap.ts), plus folderRules constructed in server.ts.
//
// Reassigned lets become mutable ctx fields here (settings, schedules, folderPins, voice,
// voiceChats, pendingFolderNotice): handlers must write ctx.<field> and read ctx.<field> at
// use time, never destructure them into const aliases (a destructured copy would go stale on
// reassignment). In-place-mutated maps/sets (titles, chatInstructions, hiddenChats,
// chatFolders, workspaceConfigs, subagentParents, conversationIndex, chatActivity) are never
// reassigned, so server.ts may alias those objects from ctx and keep reading them directly.
// Runtime singletons (wss, server, registry, trackers, chatSockets, viewMetrics) live in
// AppRuntime below (F5-3/PR2-1): constructed in server.ts and assembled into ctx.runtime
// after the registry exists; constructions stay in server.ts, only storage moved.
import type { Conversation, ConversationWatch } from "@earendil-works/pi-durable";
import type { Server } from "node:http";
import type { WebSocket, WebSocketServer } from "ws";
import type { BillionContextSettings } from "./extensions/billion-context/settings.js";
import type { ChatActivity } from "./chats/chat-activity.js";
import type { ChatFolders } from "./folders/chat-folder.js";
import type { ChatOrder } from "./folders/chat-order.js";
import type { ChatInstructions } from "./chats/chat-instructions.js";
import type { ChatModelSettings } from "./chats/chat-model.js";
import type { ChatStateBackend } from "./chats/chat-state-db.js";
import type { ChatStateStore } from "./chats/chat-state.js";
import type { Titles } from "./chats/chats.js";
import type { Config } from "./lib/config.js";
import type { ConversationIndex } from "./chats/conversation-index.js";
import type { DelegateSettings } from "./extensions/delegate/settings.js";
import type { ExplicitStopSettings } from "./chats/explicit-stop.js";
import type { FolderRules } from "./folders/folder-rules.js";
import type { openHarness } from "./agent/harness.js";
import type { KeepGoingSettings } from "./agent/keep-going-hook.js";
import type { PortalStore } from "./secrets/portal.js";
import type { ReviewSettings } from "./agent/review.js";
import type { ScheduleRecord } from "./chats/schedule.js";
import type { SharedChatWatchRegistry } from "./ws/shared-chat-watch.js";
import type { SubagentParents } from "./chats/subagent-parents.js";
import type { ThinkingSettings } from "./chats/thinking.js";
import type { createTurnLimitWatcher } from "./agent/turn-limit.js";
import type { ViewMetrics } from "./ws/view-metrics.js";
import type { VoiceClient } from "./integrations/voice.js";
import type { TurnClient } from "./integrations/turn.js";
import type { WorkingTracker } from "./agent/working-watch.js";
import type { WorkspaceConfigs } from "./folders/workspace-config.js";

type OpenedHarness = Awaited<ReturnType<typeof openHarness>>;

export interface OpenedAppContext {
	config: Config;
	accessToken: string;
	backend: ChatStateBackend;
	// Post-harness stores (bootstrapPostHarness).
	explicitStops: ExplicitStopSettings;
	chatModels: ChatModelSettings;
	chatState: ChatStateStore;
	watchTurnLimit: ReturnType<typeof createTurnLimitWatcher>;
	// Opened-harness fields.
	harness: OpenedHarness["harness"];
	root: OpenedHarness["root"];
	models: OpenedHarness["models"];
	credentials: OpenedHarness["credentials"];
	secretStore: OpenedHarness["secretStore"];
	searchSettings: OpenedHarness["searchSettings"];
	customProviders: OpenedHarness["customProviders"];
	secretKeys: OpenedHarness["secretKeys"];
	delegateCounts: OpenedHarness["delegateCounts"];
	contextLimits: OpenedHarness["contextLimits"];
	enforcement: OpenedHarness["enforcement"];
	liveConversations: OpenedHarness["liveConversations"];
	codemodeSandbox: OpenedHarness["codemodeSandbox"];
	codemodeFunnel: OpenedHarness["codemodeFunnel"];
	mcp: OpenedHarness["mcp"];
	runnerUrl: OpenedHarness["runnerUrl"];
	runnerToken: OpenedHarness["runnerToken"];
	// Mutable fields: reassigned at runtime, always read/written as ctx.<field> (see header).
	settings: OpenedHarness["settings"];
	voice: VoiceClient;
	turn: TurnClient;
	schedules: ScheduleRecord[];
	voiceChats: Record<string, string>;
	folderPins: string[];
	chatOrder: ChatOrder;
	pendingFolderNotice: string | undefined;
	// Server-constructed (folderRules) and server portal store (distinct from the harness-internal one).
	portalStore: PortalStore;
	folderRules: FolderRules;
	// Post-harness loads (in-place-mutated maps/sets; aliases from ctx are safe).
	titles: Titles;
	chatInstructions: ChatInstructions;
	hiddenChats: Set<string>;
	chatActivity: ChatActivity;
	// Pre-harness fields (bootstrapPreHarness; constructed before openHarness, never reassigned).
	chatFolders: ChatFolders;
	workspaceConfigs: WorkspaceConfigs;
	subagentParents: SubagentParents;
	reviews: ReviewSettings;
	thinking: ThinkingSettings;
	keepGoing: KeepGoingSettings;
	billionContext: BillionContextSettings;
	delegates: DelegateSettings;
	conversationIndex: ConversationIndex;
}

/** F5-3 (PR2-1) runtime singletons: constructed in server.ts, assembled into ctx.runtime
 * after the shared-chat-watch registry exists (before wss.on("connection")). Read
 * ctx.runtime.* at fire/use time, never alias into a const (the locals in server.ts are
 * the same objects; this is the canonical, handler-visible home). */
export interface AppRuntime {
	server: Server;
	wss: WebSocketServer;
	voiceWss: WebSocketServer;
	workingTracker: WorkingTracker;
	sharedChatWatches: SharedChatWatchRegistry<ConversationWatch["value"], WebSocket>;
	chatSockets: Map<string, Set<WebSocket>>;
	viewMetrics: ViewMetrics;
	watchConversations: Map<string, Conversation>;
	fanoutStringifyMs: Map<string, number>;
}

export type AppContext = OpenedAppContext & { runtime: AppRuntime };

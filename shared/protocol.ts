// Shared wire protocol (Arch F1): the one ClientMessage union the browser sends to the app
// (src/server.ts parses and dispatches it), plus ScheduleTiming which ClientMessage's
// schedule-add variant carries. Pure types, zero imports, so app and browser can both use
// this shape without importing src/. The `build` reply is deliberately NOT a ClientMessage:
// it is a server reply (ServerMessage below carries it), so it is excluded here.
// folder-move stays a ClientMessage for compat.

// A schedule fires with one of these timings. v1 kinds: every / daily /
// weekly; full cron expressions are deferred (PLAN SE1).
export type ScheduleTiming =
	| { kind: "every"; everySeconds: number }
	| { kind: "daily"; time: string; timeZone: string }
	| { kind: "weekly"; time: string; timeZone: string; weekdays: number[] }; // weekdays: 1=Mon..7=Sun

// Optional per-request correlation id (Arch F PR3-2 + review fix): a client may stamp
// any request with requestId; the router echoes it on every DIRECT reply (any
// ServerMessage type) via the scoped session — broadcasts/fan-out stay unstamped.
// Only some ServerMessage variants declare the field (result); the echo on other
// variants is an additive runtime field the client settle logic reads.
export type RequestMeta = { requestId?: string };

export type ClientMessage =
	| { type: "chat.submit"; content: string; spoken?: true; whenBusy?: "steer" | "followUp" } & RequestMeta
	// Delete one queued steer/follow-up (its pi.inbox submission id, as sent in the view's `queued` list).
	| { type: "chat.queued-delete"; id: number } & RequestMeta
	// Steer one queued message now: withdraw it and resubmit its full server-side text as a steer (Card 3C).
	| { type: "chat.queued-steer-now"; id: number } & RequestMeta
	// Deliver a delegate report held behind an explicit Stop (bug E): chat-scoped, deliberately no id
	// (reports carry none); the whole held inbox is delivered via a continue.
	| { type: "chat.queued-deliver-now" } & RequestMeta
	// Voice status (audio.cpp) stays on the main socket; voice.stt/voice.tts moved to the
	// voice socket (the VoiceClientMessage union below, PLAN V0-2).
	| { type: "voice.status" } & RequestMeta
	| { type: "audio.url"; ttsUrl: string; sttUrl: string; ttsEmotion?: string; ttsModel?: string } & RequestMeta
	| { type: "chat.abort" } & RequestMeta
	| { type: "chat.fork"; entryId: number } & RequestMeta
	| { type: "chat.delete"; conversationId: number | string } & RequestMeta
	| { type: "chat.new"; folder?: string } & RequestMeta
	| { type: "chat.list" } & RequestMeta
	// Scheduled and recurring events (PLAN SE1). Adding targets the active chat unless chatId is given.
	| { type: "schedule.list" } & RequestMeta
	| { type: "schedule.add"; title?: string; content: string; chatId?: number | string; timing: ScheduleTiming } & RequestMeta
	| { type: "schedule.delete"; id: string } & RequestMeta
	| { type: "schedule.toggle"; id: string } & RequestMeta
	| { type: "schedule.run"; id: string } & RequestMeta
	| { type: "chat.open"; conversationId: number } & RequestMeta
	| { type: "chat.resync" } & RequestMeta
	// Load-earlier paging (PLAN LE1): the browser asks for the page of entries just
	// before the oldest entry it holds (beforeEntryId, exclusive) in its open chat.
	| { type: "chat.earlier"; conversationId: number; beforeEntryId: number } & RequestMeta
	| { type: "settings.set"; modelId: string; provider?: string; thinkingLevel?: string; contextLimit: number; maxTurns: number; maxSubagents?: number; lanAllowCidrs?: string } & RequestMeta
	| { type: "settings.chat-instructions"; text: string } & RequestMeta
	// Home Assistant voice keys (goal 10). The plain key is returned once, by api-key-create only.
	| { type: "api-key.list" } & RequestMeta
	| { type: "api-key.create"; label: string } & RequestMeta
	| { type: "api-key.revoke"; id: string } & RequestMeta
	// Workspace (folder) settings. The folder's rules are its AGENTS.md; the folder must be one a chat uses.
	| { type: "workspace.get"; folder: string } & RequestMeta
	| { type: "workspace.set-config"; folder: string; config: unknown } & RequestMeta
	// Pinned folders (sidebar): pin or unpin one folder, or move a pinned folder up/down.
	| { type: "folder.pin"; folder: string; pinned: boolean } & RequestMeta
	| { type: "folder.move"; folder: string; dir: number } & RequestMeta
	// Full folder order after a drag (sidebar). The saved list is the order shown; folders not listed keep newest-first after it.
	| { type: "folder.order"; folders: string[] } & RequestMeta
	// Full root-chat order within one folder after a drag (sidebar, PLAN CHAT-REORDER). Born canonical, no legacy alias. Forks are not listed (they follow their parent); the main chat is never listed (it stays last).
	| { type: "chat.order"; folder: string; chats: number[] } & RequestMeta
	// Rename one chat from the header (PLAN CHAT-RENAME): sets the app-side title keyed by conversation id. Born canonical, no legacy alias. Display-only; children excluded nowhere (titles are keyed the same for every chat).
	| { type: "chat.rename"; conversationId: number; title: string } & RequestMeta
	| { type: "workspace.agents-get"; folder: string } & RequestMeta
	| { type: "workspace.agents-save"; folder: string; text: string } & RequestMeta
	// Delete one workspace folder: its files on the runner, its chats hidden, its saved settings dropped. Needs re-auth.
	| { type: "folder.delete"; folder: string } & RequestMeta
	// Rename one workspace folder: the directory moves on the runner and every saved setting follows. Reversible, so no re-auth.
	| { type: "folder.rename"; folder: string; newFolder: string } & RequestMeta
	| { type: "settings.review"; on?: boolean; reviewerModel?: string; reviewerProvider?: string } & RequestMeta
	| { type: "settings.keep-going"; on?: boolean; maxContinues?: number | null; voiceHold?: boolean; conversationId?: number } & RequestMeta
	// Owner unlock of a context-enforcement lock (TOOL-LOSS Card 3): clears the lock for the active (or named) chat and suppresses re-trigger until the ratio falls below the trigger.
	| { type: "enforcement.unlock"; chatId?: number } & RequestMeta
	| { type: "settings.billion-context"; on?: boolean; protectedTools?: string[]; protectedLatestTools?: string[]; compressKeepRecent?: number; turnAligned?: boolean } & RequestMeta
	| { type: "settings.delegates"; on?: boolean } & RequestMeta
	// Per-chat model override: provider + modelId, or empty/missing modelId to inherit the default (workspace, then global).
	| { type: "settings.chat-model"; provider?: string; modelId?: string } & RequestMeta
	// Per-chat thinking override: a level, or null/""/absent to inherit the default (workspace, then global).
	| { type: "settings.thinking"; level?: string | null } & RequestMeta
	// An answer to a question the model asked (ask_user). taskId and key must match a question shown in the open chat.
	| { type: "question.answer"; taskId: number; key: string; text: string } & RequestMeta
	| { type: "delegate.cancel"; conversationId: number } & RequestMeta
	| { type: "push.decide"; taskId: number; key: string; approve: boolean; allowAlways?: boolean } & RequestMeta
	// Allow always for pushes (src/push-allowlist.ts). Changing or removing one needs the app token again, like secrets.
	| { type: "push.allow-set"; on: boolean } & RequestMeta
	// Provider keys from the browser (Anthropic, OpenAI, Meta Muse). The key is only ever sent TO the server; no message returns it.
	| { type: "auth.status" } & RequestMeta
	| { type: "build.status" } & RequestMeta
	| { type: "auth.set"; key: string; provider?: string } & RequestMeta
	| { type: "auth.clear"; provider?: string } & RequestMeta
	// Custom OpenAI-compatible providers (PLAN PROV1). Definitions are non-secret server-side
	// settings; an optional apiKey goes only TO the server (encrypted store), never back.
	| { type: "providers.set"; id: string; name?: string; baseUrl: string; models: string[]; contextWindow?: number; maxTokens?: number; apiKey?: string } & RequestMeta
	| { type: "providers.remove"; id: string } & RequestMeta
	| { type: "providers.test"; id?: string; baseUrl: string; apiKey?: string } & RequestMeta
	// Search-engine settings (Settings page): provider choice + self-hosted base URL (non-secret, stored server-side),
	// and per-provider API keys (sent TO the server only, stored encrypted, never returned — payloads carry hasKey).
	| { type: "search.set"; provider?: string; baseUrl?: string } & RequestMeta
	| { type: "search.key"; provider: string; key: string } & RequestMeta
	| { type: "search.key-remove"; provider: string } & RequestMeta
	// MCP servers (goal 8). mcp-add takes one entry in Pi's mcpServers shape; a name already in use is refused.
	| { type: "mcp.list" } & RequestMeta
	| { type: "mcp.add"; name: string; config: Record<string, unknown> } & RequestMeta
	| { type: "mcp.update"; name: string; config: Record<string, unknown> } & RequestMeta
	| { type: "mcp.remove"; name: string } & RequestMeta
	| { type: "mcp.reconnect"; name: string } & RequestMeta
	| { type: "mcp.test"; name: string; config: Record<string, unknown> } & RequestMeta
	| { type: "github.test"; repo: string; token: string } & RequestMeta
	// Remote machines (portal-mcp-server). Keygen, add and remove need the app token again, like secrets.
	| { type: "portal.status" } & RequestMeta
	| { type: "portal.keygen"; replace?: boolean } & RequestMeta
	| { type: "portal.scan"; host: string; port?: number } & RequestMeta
	| { type: "portal.host-add"; scanId: string; name: string; user: string; confirmFingerprint: string } & RequestMeta
	| { type: "portal.host-remove"; name: string } & RequestMeta
	| { type: "portal.test"; name: string } & RequestMeta
	| { type: "settings.git-remote"; url: string } & RequestMeta
	// GitHub repo <-> secret pairings (PLAN GP3): secret NAMES only; values stay in the secret store.
	| { type: "settings.github-pair"; repo: string; secret: string } & RequestMeta
	| { type: "settings.github-unpair"; repo: string } & RequestMeta
	| { type: "secrets.list" } & RequestMeta
	| { type: "secrets.reauth"; token: string } & RequestMeta
	| { type: "secrets.set"; name: string; value: string } & RequestMeta
	| { type: "secrets.remove"; name: string } & RequestMeta
	| { type: "secrets.grant"; name: string; folder: string; on: boolean } & RequestMeta;

// LIVE-STREAM: the in-flight generation partial (thinking + reply text being written), projected
// server-side by src/agent/live-partial.ts. Full views carry the whole value; view patches carry
// a liveDelta derived against the last broadcast (appended-only text, or a reset). Voice types
// below are untouched by design (LS-4).
export type LiveBlock = { kind: "thinking" | "text"; text: string; redacted?: boolean };
export type LivePartial = { key: string; blocks: LiveBlock[] };
export type LiveDelta =
	| null
	| { reset: true; live: LivePartial | null }
	| { key: string; appends: { index: number; text: string }[] };

export type ViewMessage = {
	type: "view";
	view: unknown;
	conversationId: number;
	seq: number;
	notice: string | undefined;
	working: string | null;
	workingDetail: { callId: string; name: string; status: string; text: string; truncated: boolean } | null;
	review: { on: boolean; reviewerModel?: string; reviewerProvider?: string };
	keepGoing: { on: boolean; maxContinues?: number };
	billionContext: BillionContextViewConfig;
	delegates: boolean;
	internet: { on: boolean; inherited: boolean };
	thinking: { level: string | null; global: string };
	model: { provider: string; modelId: string; default: { provider: string; modelId: string } };
	questions: unknown;
	queued: unknown;
	pushes: unknown;
	subagents: unknown;
	delegateCounts: { running: number; max: number };
	stats: unknown;
	live: LivePartial | null;
};

export type BillionContextViewConfig = {
	on?: boolean;
	protectedTools?: string[];
	protectedLatestTools?: string[];
	compressKeepRecent?: number;
	turnAligned?: boolean;
};

// Server replies (Arch F2): every message src/server.ts sends back over the socket. Envelope-lite:
// discriminants and top-level fields mirror the producers exactly, with no index-signature escape
// hatch on any variant; deep payloads (the view itself, settings/models, chat rows, the provider
// map, schedules, and the MCP/portal/workspace payloads) stay unknown here and their strict
// sub-types stay in their src modules, so this file never duplicates them and cannot drift.
// ViewMessage above is the buildViewPayload reply, also a ServerMessage member. Its
// view/stats/questions/queued/pushes/subagents fields are opaque unknown here. Arch E2:
// seq (per-chat broadcast sequence minted in src/ws/view-patch.ts) rides every full view,
// and the view-patch variant below carries streaming deltas against it (appended/dropped
// entries plus volatile fields verbatim; settings fields only where changed since the last
// broadcast). A client gap on baseSeq/seq sends chat.resync and the server answers with a
// fresh full view to that socket only.

export type ServerMessage =
	| ViewMessage
	| { type: "view-earlier"; conversationId: number; entries: unknown[]; hasMore: boolean }
	| { type: "view-patch"; conversationId: number; seq: number; baseSeq: number; entries: unknown[]; droppedIds: string[]; notice: string | undefined; working: string | null; workingDetail: { callId: string; name: string; status: string; text: string; truncated: boolean } | null; review?: { on: boolean; reviewerModel?: string; reviewerProvider?: string }; keepGoing?: { on: boolean; maxContinues?: number }; billionContext?: BillionContextViewConfig; delegates?: boolean; internet?: { on: boolean; inherited: boolean }; thinking?: { level: string | null; global: string }; model?: { provider: string; modelId: string; default: { provider: string; modelId: string } }; questions: unknown; queued: unknown; pushes: unknown; subagents: unknown; delegateCounts: { running: number; max: number }; stats: unknown; liveDelta: LiveDelta }
	| { type: "error"; message: string }
	| { type: "result"; ok: boolean; error?: string; kind?: "answer" | "push" | "delegate-cancel" | "api-key"; taskId?: number; key?: string; conversationId?: number; reauth?: true; restoreText?: string; unlocked?: boolean; requestId?: string }
	| { type: "open"; conversationId: number; title: string; instructions: string; modelInstructions: string; folder: string; folderNotice: string | null; pushAllow: boolean; subagent: { role: string; parentId: string } | null }
	| { type: "settings"; settings: unknown; models: unknown; contextWindow: number; gitRemoteUrl: string; githubRepos: { repo: string; secret: string }[]; ttsUrl: string; sttUrl: string; ttsEmotion: string; ttsModel?: string; hasTtsVoiceSample?: boolean; ttsVoiceSample?: { fileName: string; ext: string; bytes: number; uploadedAt: string; enrolled: boolean } | null; search: { provider: string; baseUrl: string | null; providers: { id: string; label: string; hasKey: boolean; needsKey: boolean; customUrl: boolean }[] }; version: string; gitSha: string; customProviders?: { id: string; name?: string; baseUrl: string; models: string[]; contextWindow?: number; maxTokens?: number; hasKey: boolean }[] }
	| { type: "chats"; chats: unknown; granted: string[]; pinned: string[]; chatOrder: Record<string, number[]>; mainId: number; attention: unknown }
	| { type: "chats-working"; working: Record<string, string>; attention: unknown; failed: Record<string, string> }
	| { type: "schedules"; schedules: unknown }
	| { type: "workspace"; folder: string; chats: number; config: unknown; effective: { provider: string; modelId: string; contextLimit: number; maxTurns: number }; warning: string | null; voiceTools: boolean; scope: string; internet: boolean; mcp: unknown }
	| { type: "workspace-agents"; folder: string; found: boolean; text: string }
	| { type: "chat-instructions"; conversationId: number; instructions: string }
	| { type: "api-keys"; keys: { id: string; label: string; createdAt: string }[] }
	| { type: "api-key-created"; key: string; record: { id: string; label: string; createdAt: string } }
	| { type: "folder-deleted"; folder: string }
	| { type: "folder-renamed"; folder: string; newFolder: string }
	| { type: "review"; conversationId: number; on: boolean; reviewerModel?: string; reviewerProvider?: string }
	| { type: "billioncontext"; conversationId: number; on: boolean; config: BillionContextViewConfig }
	| { type: "delegates"; conversationId: number; on: boolean }
	| { type: "chatmodel"; conversationId: number; model: { provider: string; modelId: string; default: { provider: string; modelId: string } } }
	| { type: "thinking"; conversationId: number; level: string | null; global: string }
	| { type: "keepgoing"; conversationId: number; on: boolean; maxContinues?: number }
	| { type: "push-allow"; conversationId: string; on: boolean }
	| { type: "build"; id: string }
	| { type: "auth"; anthropic: unknown; providers: Record<string, unknown> }
	| { type: "secrets"; available: boolean; names: unknown; reauthed: boolean; reauthLeftMs: number; folders: string[]; grants: unknown; githubRepos: { repo: string; secret: string }[] }
	| { type: "portal"; configured: boolean; reauthed: boolean; keyPresent: boolean; fingerprint: string; publicKey: string; hosts: unknown; connected: boolean; error?: string }
	| { type: "portal-scan"; scanId: string; host: string; port: number; keyType: string; fingerprint: string }
	| { type: "portal-test"; name: string; ok: boolean; output: string }
	| { type: "mcp"; servers: unknown; configs: Record<string, unknown>; configErrors: string[] }
	| { type: "mcp-test"; name: string; ok: boolean; tools?: string[]; error?: string }
	| { type: "providers-test"; ok: boolean; models?: string[]; error?: string }
	| { type: "github-test"; repo: string; ok: boolean; error?: string }
	| { type: "voice"; available: boolean; ttsAvailable: boolean; sttAvailable: boolean; maxSpeechChars: number };

// Voice socket (/ws/voice, PLAN V0-2): STT/TTS and turn control on their own socket so a slow
// speech server never blocks the main socket's serial queue (Bug A). Every message carries
// turnId + chatId; both sides drop messages for an older turn or another chat. Binary frames:
// byte 0 kind (1 mic audio up, 2 reply audio down), bytes 1-4 turn uint32 LE, then PCM16 LE mono.
export type VoiceChatId = number | string | null;

export interface VoiceTimingMarks {
	speechEnd?: number;
	transcriptReady?: number;
	runStarted?: number;
	firstModelText?: number;
	firstTtsAudioByte?: number;
	firstSoundPlayed?: number;
}

export type VoiceClientMessage =
	| { type: "turn.start"; turnId: number; chatId: VoiceChatId }
	| { type: "turn.end"; turnId: number; chatId: VoiceChatId; reason: "silence" | "model" | "manual" | "cap" }
	| { type: "turn.closed"; turnId: number; chatId: VoiceChatId }
	| { type: "transcript.partial"; turnId: number; chatId: VoiceChatId; text: string }
	| { type: "transcript.final"; turnId: number; chatId: VoiceChatId; text: string }
	| { type: "reply.start"; turnId: number; chatId: VoiceChatId }
	| { type: "reply.end"; turnId: number; chatId: VoiceChatId }
	| { type: "reply.text-played"; turnId: number; chatId: VoiceChatId }
	| { type: "playback.paused"; turnId: number; chatId: VoiceChatId; playedSamples?: number }
	| { type: "playback.resumed"; turnId: number; chatId: VoiceChatId }
	| { type: "interrupt.confirm"; turnId: number; chatId: VoiceChatId }
	| { type: "interrupt.cancel"; turnId: number; chatId: VoiceChatId }
	| { type: "timing"; turnId: number; chatId: VoiceChatId; marks: VoiceTimingMarks }
	| { type: "voice.stt"; turnId: number; chatId: VoiceChatId; audio: string; mime?: string } & RequestMeta
	| { type: "voice.tts"; turnId: number; chatId: VoiceChatId; text: string } & RequestMeta;

export type VoiceServerMessage =
	| { type: "voice-text"; turnId: number; chatId: VoiceChatId; requestId?: string; text: string }
	| { type: "voice-audio"; turnId: number; chatId: VoiceChatId; requestId?: string; audio: string; mime: string }
	| { type: "result"; ok: false; error: string; turnId?: number; chatId?: VoiceChatId; requestId?: string }
	| { type: "transcript.partial"; turnId: number; chatId: VoiceChatId; text: string }
	| { type: "transcript.final"; turnId: number; chatId: VoiceChatId; text: string }
	| { type: "reply.start"; turnId: number; chatId: VoiceChatId }
	| { type: "reply.end"; turnId: number; chatId: VoiceChatId }
	| { type: "turn.closed"; turnId: number; chatId: VoiceChatId }
	| { type: "interrupt.confirm"; turnId: number; chatId: VoiceChatId }
	| { type: "interrupt.cancel"; turnId: number; chatId: VoiceChatId };

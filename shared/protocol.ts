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

export type ClientMessage =
	| { type: "submit"; content: string; whenBusy?: "steer" | "followUp" }
	// Delete one queued steer/follow-up (its pi.inbox submission id, as sent in the view's `queued` list).
	| { type: "queued-delete"; id: number }
	// Steer one queued message now: withdraw it and resubmit its full server-side text as a steer (Card 3C).
	| { type: "queued-steer-now"; id: number }
	// Deliver a delegate report held behind an explicit Stop (bug E): chat-scoped, deliberately no id
	// (reports carry none); the whole held inbox is delivered via a continue.
	| { type: "queued-deliver-now" }
	// Voice (audio.cpp). audio is base64 of the browser clip; text is the reply to read aloud.
	| { type: "voice-status" }
	| { type: "voice-stt"; audio: string; mime?: string }
	| { type: "voice-tts"; text: string }
	| { type: "audio-url"; ttsUrl: string; sttUrl: string; ttsEmotion?: string }
	| { type: "abort" }
	| { type: "fork"; entryId: number }
	| { type: "delete"; conversationId: number | string }
	| { type: "new"; folder?: string }
	| { type: "list" }
	// Scheduled and recurring events (PLAN SE1). Adding targets the active chat unless chatId is given.
	| { type: "schedules" }
	| { type: "schedule-add"; title?: string; content: string; chatId?: number | string; timing: ScheduleTiming }
	| { type: "schedule-delete"; id: string }
	| { type: "schedule-toggle"; id: string }
	| { type: "schedule-run"; id: string }
	| { type: "open"; conversationId: number }
	| { type: "settings"; modelId: string; provider?: string; thinkingLevel?: string; contextLimit: number; maxTurns: number; maxSubagents?: number }
	| { type: "chat-instructions"; text: string }
	// Home Assistant voice keys (goal 10). The plain key is returned once, by api-key-create only.
	| { type: "api-keys-get" }
	| { type: "api-key-create"; label: string }
	| { type: "api-key-revoke"; id: string }
	// Workspace (folder) settings. The folder's rules are its AGENTS.md; the folder must be one a chat uses.
	| { type: "workspace-get"; folder: string }
	| { type: "workspace-config"; folder: string; config: unknown }
	// Pinned folders (sidebar): pin or unpin one folder, or move a pinned folder up/down.
	| { type: "folder-pin"; folder: string; pinned: boolean }
	| { type: "folder-move"; folder: string; dir: number }
	// Full folder order after a drag (sidebar). The saved list is the order shown; folders not listed keep newest-first after it.
	| { type: "folder-order"; folders: string[] }
	| { type: "workspace-agents-get"; folder: string }
	| { type: "workspace-agents-save"; folder: string; text: string }
	// Delete one workspace folder: its files on the runner, its chats hidden, its saved settings dropped. Needs re-auth.
	| { type: "folder-delete"; folder: string }
	// Rename one workspace folder: the directory moves on the runner and every saved setting follows. Reversible, so no re-auth.
	| { type: "folder-rename"; folder: string; newFolder: string }
	| { type: "review"; on?: boolean; reviewerModel?: string; reviewerProvider?: string }
	| { type: "keepgoing"; on?: boolean; maxContinues?: number | null }
	| { type: "billioncontext"; on?: boolean }
	| { type: "delegates"; on?: boolean }
	// Per-chat model override: provider + modelId, or empty/missing modelId to inherit the default (workspace, then global).
	| { type: "chatmodel"; provider?: string; modelId?: string }
	// Per-chat thinking override: a level, or null/""/absent to inherit the default (workspace, then global).
	| { type: "thinking"; level?: string | null }
	// An answer to a question the model asked (ask_user). taskId and key must match a question shown in the open chat.
	| { type: "answer"; taskId: number; key: string; text: string }
	| { type: "delegate-cancel"; conversationId: number }
	| { type: "push-decide"; taskId: number; key: string; approve: boolean; allowAlways?: boolean }
	// Allow always for pushes (src/push-allowlist.ts). Changing or removing one needs the app token again, like secrets.
	| { type: "push-allow-set"; on: boolean }
	// Provider keys from the browser (Anthropic, OpenAI, Meta Muse). The key is only ever sent TO the server; no message returns it.
	| { type: "auth-status" }
	| { type: "build-status" }
	| { type: "auth-set"; key: string; provider?: string }
	| { type: "auth-clear"; provider?: string }
	// MCP servers (goal 8). mcp-add takes one entry in Pi's mcpServers shape; a name already in use is refused.
	| { type: "mcp-list" }
	| { type: "mcp-add"; name: string; config: Record<string, unknown> }
	| { type: "mcp-update"; name: string; config: Record<string, unknown> }
	| { type: "mcp-remove"; name: string }
	| { type: "mcp-reconnect"; name: string }
	// Remote machines (portal-mcp-server). Keygen, add and remove need the app token again, like secrets.
	| { type: "portal-status" }
	| { type: "portal-keygen"; replace?: boolean }
	| { type: "portal-scan"; host: string; port?: number }
	| { type: "portal-host-add"; scanId: string; name: string; user: string; confirmFingerprint: string }
	| { type: "portal-host-remove"; name: string }
	| { type: "portal-test"; name: string }
	| { type: "git-remote"; url: string }
	| { type: "secrets-list" }
	| { type: "secrets-reauth"; token: string }
	| { type: "secrets-set"; name: string; value: string }
	| { type: "secrets-remove"; name: string }
	| { type: "secret-grant"; name: string; folder: string; on: boolean };

export type ViewMessage = {
	type: "view";
	view: unknown;
	conversationId: number;
	notice: string | undefined;
	working: string | null;
	workingDetail: { callId: string; name: string; status: string; text: string; truncated: boolean } | null;
	review: { on: boolean; reviewerModel?: string; reviewerProvider?: string };
	keepGoing: { on: boolean; maxContinues?: number };
	billionContext: boolean;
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
};

// Server replies (Arch F2): every message src/server.ts sends back over the socket. Envelope-lite:
// discriminants and top-level fields mirror the producers exactly, with no index-signature escape
// hatch on any variant; deep payloads (the view itself, settings/models, chat rows, the provider
// map, schedules, and the MCP/portal/workspace payloads) stay unknown here and their strict
// sub-types stay in their src modules, so this file never duplicates them and cannot drift.
// ViewMessage above is the buildViewPayload reply, also a ServerMessage member. Its
// view/stats/questions/queued/pushes/subagents fields are opaque unknown for now; Arch E
// (patch/resync messages) tightens them.

export type ServerMessage =
	| ViewMessage
	| { type: "error"; message: string; reauth?: true; restoreText?: string }
	| { type: "open"; conversationId: number; title: string; instructions: string; modelInstructions: string; folder: string; folderNotice: string | null; pushAllow: boolean; subagent: { role: string; parentId: string } | null }
	| { type: "settings"; settings: unknown; models: unknown; contextWindow: number; gitRemoteUrl: string; ttsUrl: string; sttUrl: string; ttsEmotion: string; version: string; gitSha: string }
	| { type: "chats"; chats: unknown; granted: string[]; pinned: string[]; mainId: number; attention: unknown }
	| { type: "chats-working"; working: Record<string, string>; attention: unknown; failed: Record<string, string> }
	| { type: "schedules"; schedules: unknown }
	| { type: "workspace"; folder: string; chats: number; config: unknown; effective: { provider: string; modelId: string; contextLimit: number; maxTurns: number }; warning: string | null; voiceTools: boolean; codemode: boolean; scope: string; internet: boolean; mcp: unknown }
	| { type: "workspace-agents"; folder: string; found: boolean; text: string }
	| { type: "chat-instructions"; conversationId: number; instructions: string }
	| { type: "api-keys"; keys: { id: string; label: string; createdAt: string }[] }
	| { type: "api-key-created"; key: string; record: { id: string; label: string; createdAt: string } }
	| { type: "api-key-error"; message: string }
	| { type: "folder-deleted"; folder: string }
	| { type: "folder-renamed"; folder: string; newFolder: string }
	| { type: "review"; conversationId: number; on: boolean; reviewerModel?: string; reviewerProvider?: string }
	| { type: "billioncontext"; conversationId: number; on: boolean }
	| { type: "delegates"; conversationId: number; on: boolean }
	| { type: "chatmodel"; conversationId: number; model: { provider: string; modelId: string; default: { provider: string; modelId: string } } }
	| { type: "thinking"; conversationId: number; level: string | null; global: string }
	| { type: "keepgoing"; conversationId: number; on: boolean; maxContinues?: number }
	| { type: "answer-result"; ok: boolean; taskId: number; key: string; error?: string }
	| { type: "delegate-cancel-result"; ok: boolean; conversationId: number }
	| { type: "push-result"; ok: boolean; taskId: number; key: string; error?: string; approve?: boolean; allowAlways?: boolean }
	| { type: "push-allow"; conversationId: string; on: boolean }
	| { type: "build"; id: string }
	| { type: "auth"; anthropic: unknown; providers: Record<string, unknown> }
	| { type: "secrets"; available: boolean; names: unknown; reauthed: boolean; reauthLeftMs: number; folders: string[]; grants: unknown }
	| { type: "portal"; configured: boolean; reauthed: boolean; keyPresent: boolean; fingerprint: string; publicKey: string; hosts: unknown; connected: boolean; error?: string }
	| { type: "portal-scan"; scanId: string; host: string; port: number; keyType: string; fingerprint: string }
	| { type: "portal-test"; name: string; ok: boolean; output: string }
	| { type: "mcp"; servers: unknown; configs: Record<string, unknown>; configErrors: string[] }
	| { type: "voice"; available: boolean; ttsAvailable: boolean; sttAvailable: boolean; maxSpeechChars: number }
	| { type: "voice-text"; text: string }
	| { type: "voice-audio"; audio: string; mime: string };

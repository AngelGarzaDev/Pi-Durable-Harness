import { createServer } from "node:http";
import { Readable } from "node:stream";
import { appendFileSync, readFileSync } from "node:fs";
import { ConversationBusy, LiveDoc } from "@earendil-works/pi-durable";
import { bearerKey, checkLabel, createApiKey, findApiKey, loadApiKeys, publicApiKeys, revokeApiKey } from "./api-keys.js";
import { clampMaxContinues } from "./keep-going.js";
import { createTurnLimitWatcher, latestTurnLimitCheck } from "./turn-limit.js";
import { MAX_API_BODY, completionBody, errorBody, latestAnswer, modelList, parseChatRequest } from "./openai-api.js";
import { failureNotice } from "./notice.js";
import { workingLabel, workingToolDetail } from "./working.js";
import { chatStats, type StatsEntry } from "./chat-stats.js";
import { ViewMetrics } from "./view-metrics.js";
import { SharedChatWatchRegistry, type SharedWatchHandle } from "./shared-chat-watch.js";
import { WorkingTracker, type AttentionMap } from "./working-watch.js";
import { AnswerSignal, checkAnswer, pendingQuestions } from "./ask.js";
import { hasStrandedQueuedMessage, queuedMessages, queuedSteerNowText } from "./steer.js";
import { ExplicitStopSettings } from "./explicit-stop.js";
import { ChatModelSettings, withChatModel } from "./chat-model.js";
import { CodemodeNarrowedSettings } from "./codemode-narrowed.js";
import { ReviewSettings } from "./review.js";
import { ThinkingSettings } from "./thinking.js";
import { KeepGoingSettings } from "./keep-going-hook.js";
import { BillionContextSettings } from "./billion-context/settings.js";
import { DelegateSettings } from "./delegate/settings.js";
import { ChatStateStore } from "./chat-state.js";
import { ConversationIndex } from "./conversation-index.js";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "./chat-state-shared.js";
import { retireChatStateLegacy } from "./chat-state-retire.js";
import { PushDecisionSignal, pendingPushes } from "./push-approval.js";
import { runningSubagents, DelegateCancelledSignal, foregroundCancelKey, requestDelegateCancel } from "./delegate/tool.js";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { loadConfig, proxyClientKey, readRunnerToken } from "./config.js";
import { checkProviderKeyFormat, clearProviderKey, isProviderId, providerStatus, setProviderKey, PROVIDER_SECRET_BY_ID } from "./credentials.js";
import { SESSION_COOKIE, isAuthed, readAccessToken, sessionValue, tokenMatches } from "./auth.js";
import { applySettings, context, listModels, modelInfo, openHarness } from "./harness.js";
import { RemoteExecutionEnv } from "./tools/remote-env.js";
import { scopeFor } from "./confine.js";
import { checkSettings, isThinkingLevel, loadGitRemote, providerOf, saveGitRemote, saveSettings, type ChatSettings } from "./settings.js";
import { checkRemoteUrl } from "./git-policy.js";
import type { Conversation, ConversationId, ConversationRecord, ConversationWatch, Cursor, EntryId, SubmissionId, TaskId } from "@earendil-works/pi-durable";
import { collectPages, loadTitles, saveTitles, titleFrom, type Titles } from "./chats.js";
import { AGENTS_FILE, AGENTS_HEADER, combineInstructions, newAgentsFileText, readFolderAgents, stripLegacyBlock, workspaceLocationText } from "./agents-md.js";
import { STAGE_ID_RE, STAGING_DIR, UPLOAD_MAX_BYTES, UPLOAD_MAX_TRIES, newStageId, sanitizeRelativePath, sanitizeUploadName, uploadLimit } from "./uploads.js";
import { createHash, randomBytes } from "node:crypto";
import { PROVIDER_SECRET_NAMES, REAUTH_WINDOW_MS, auditSecret, isReauthed, openSecretStore } from "./secret-store.js";
import { loadGrants, saveGrants, withGrant } from "./secret-grants.js";
import { effectivePushAllowed, foldersToMigrate, grantAfterDecision, isAllowed, loadAllowances, saveAllowances, withAllowance } from "./push-allowlist.js";
import { GITHUB_TOKEN_SECRET } from "./git-push.js";
import { loadHiddenChats, saveHiddenChats, nextVisibleChat } from "./hidden-chats.js";
import { loadSubagentParents, pruneSubagentParents, recordSubagentParent, removeSubagentParents, saveSubagentParents, type SubagentParents } from "./subagent-parents.js";
import { FOLDER_RE, WORKSPACE_ROOT, checkFolderName, defaultFolderFor, folderPath, isReservedFolderName, isUnfiledFolderName, loadChatFolders, saveChatFolders, type ChatFolders } from "./chat-folder.js";
import { migrateFolderlessChats } from "./folder-migration.js";
import { checkChatInstructions, loadChatInstructions, saveChatInstructions, type ChatInstructions } from "./chat-instructions.js";
import { FolderRules, loadLegacyRules, saveLegacyRules } from "./folder-rules.js";
import { loadFolderPins, pinnedMove, pinnedSet, saveFolderPins } from "./folder-pins.js";
import { loadChatActivity, pruneChatActivity, removeChatActivity, saveChatActivity, stampChatActivity, type ChatActivity } from "./chat-activity.js";
import { checkWorkspaceConfig, mcpDisabledFor, loadWorkspaceConfigs, resolveSettings, saveWorkspaceConfigs, type WorkspaceConfigs } from "./workspace-config.js";
import { planFolderDelete } from "./folder-delete.js";
import { planFolderRename } from "./folder-rename.js";
import { readMcpConfig } from "./mcp-config.js";
import { PORTAL_SERVER } from "./mcp.js";
import { REA_SERVER } from "./rea.js";
import { ANDROID_SERVER } from "./android.js";
import { PortalStore } from "./portal.js";
import { VoiceClient, VoiceError, MAX_AUDIO_BYTES, MAX_SPEECH_CHARS, DEFAULT_TIMEOUT_MS } from "./voice.js";
import { loadVoiceChats, saveVoiceChats } from "./voice-chats.js";
import { checkAudioUrl, checkTtsEmotion, loadSavedAudioUrls, resolveAudioUrls, saveAudioUrls } from "./audio-settings.js";
import { PortalConfigError } from "./portal-keys.js";
import { LoginLimiter, SECURITY_HEADERS, errorRef, originAllowed } from "./guard.js";
import { checkTiming, dueFires, fireRequestId, loadSchedules, makeSchedule, newScheduleId, nextRunAfter, saveSchedules, type ScheduleRecord, type ScheduleTiming } from "./schedule.js";

type ClientMessage =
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
	| { type: "build"; id: string }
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

const config = loadConfig();
// Fail closed at startup: the encrypted secret store is mandatory, so open/validate it before anything
// else starts (and long before listening). A missing, unreadable, empty or non-64-hex master key throws
// here and the process exits non-zero; openHarness opens the store again on its startup path.
openSecretStore(config.dataDir, config.masterKeyFile);
const accessToken = readAccessToken(config.tokenFile);
// Chat folders and workspace configs are loaded here, before openHarness (BUG-19): the harness closures
// passed in below (folder/scope/internet/delegate) read them, and openHarness may resume chats — which can
// run tools — before it returns, so they must not be in the temporal dead zone at that point.
// Arch B3b/B4c: open (and migrate) the shared chat-state backend before any settings class is
// constructed AND before migrateFolderlessChats below (Option B ordering) — migrateChatState must
// run before any DB write (load-bearing), folder-migration then persists its final folder map
// through this backend, and a corrupt DB throws here so startup fails loud instead of serving
// garbage per-chat state.
const backend = sharedChatStateBackend(config.dataDir);
// Phase 3 start-up migration, before the folder load below (BUG-19): every chat gets a real folder
// (folderless chats become chat-<id>), per-chat internet overrides fold into folder settings, and legacy
// root secret grants are redistributed. Its one-time notice is sent once, with the first open reply.
const folderMigration = migrateFolderlessChats({ workspaceRoot: WORKSPACE_ROOT, dataDir: config.dataDir, backend });
// Arch B6: retire legacy chat-state files once, env-gated (see below),
// after folder-migration (which raw-reads chat-folders.json) and before the folder load.
// Called unconditionally every boot: retire returns "off" when disabled, and the
// resume-after-crash path (retired meta present) must run even with the flag unset.
const result = retireChatStateLegacy(config.dataDir, backend, { enabled: process.env.PDW_RETIRE_CHAT_STATE_LEGACY === "1" });
if (result.status !== "off") console.log(`chat-state-retire: ${result.status}`, result.reasons ?? "");
// The app container has no workspace mount, so the migration's directory moves cannot land here in
// deployment. Ask the runner (which owns the workspace) to adopt each numeric chat's private
// pdw-chat-<id> folder into its chat-<id> folder. Best-effort and idempotent: a missing source is a
// no-op on the runner, failures are logged and retried next start, and startup never blocks beyond
// a few short attempts.
if (folderMigration.adoptIds.length > 0) {
	// Batched (bug 11): ONE runner call for the whole adopt list, at most 2 attempts in total.
	// Fail-soft by design: a 200 batch reply logs one line per failed id; a non-200 reply, a
	// timeout, bad JSON or a missing batch shape logs a single line. Nothing here throws out of
	// the block — startup continues and the (idempotent, no done-marker) adopt retries next start.
	try {
		const adoptToken = readRunnerToken(config.runnerTokenFile);
		let adopted = false;
		for (let attempt = 1; attempt <= 2 && !adopted; attempt++) {
			try {
				const r = await fetch(`${config.runnerUrl}/v1/folder/adopt-private-all`, {
					method: "POST",
					headers: { authorization: `Bearer ${adoptToken}`, "content-type": "application/json" },
					body: JSON.stringify({ ids: folderMigration.adoptIds }),
					signal: AbortSignal.timeout(3000),
				});
				if (!r.ok) {
					if (attempt === 2) console.log(`folder-adopt: ${folderMigration.adoptIds.length} folder(s) not adopted (runner status ${r.status}); will retry next start`);
					continue;
				}
				const data = (await r.json().catch(() => null)) as { failures?: unknown; ok?: boolean; status?: unknown } | null;
				if (!data || !Array.isArray(data.failures)) {
					// The runner maps worker errors to an embedded {ok:false,status:500} over HTTP 200.
					if (attempt === 2) console.log(`folder-adopt: ${folderMigration.adoptIds.length} folder(s) not adopted (runner status ${data?.ok === false ? String(data.status ?? 500) : "invalid reply"}); will retry next start`);
					continue;
				}
				adopted = true;
				for (const failure of data.failures as { id?: unknown; error?: unknown }[]) {
					console.log(`folder-adopt: chat ${String(failure?.id)} not adopted (${String(failure?.error ?? "unknown error")}); will retry next start`);
				}
			} catch {
				if (attempt === 2) console.log(`folder-adopt: ${folderMigration.adoptIds.length} folder(s) not adopted (runner unreachable); will retry next start`);
			}
		}
	} catch {
		console.log(`folder-adopt: ${folderMigration.adoptIds.length} folder(s) not adopted (runner unreachable); will retry next start`);
	}
}
let pendingFolderNotice: string | undefined = folderMigration.notice
	? "Folder settings changed: chats without a folder now have their own chat-<id> folder, and a chat's internet access now follows its folder's Internet setting."
	: undefined;
const chatFolders: ChatFolders = loadChatFolders(config.dataDir, backend);
const workspaceConfigs: WorkspaceConfigs = loadWorkspaceConfigs(config.dataDir);
// Per-chat internet overrides were removed by the Phase 3 migration above (folded into folder settings).
// "Allow always" moved from per-chat to the folder level: migrate each legacy per-chat allowance
// (push-allow.json) into its chat's effective folder setting (WorkspaceConfig.pushWithoutAsking), then clear
// the legacy file. Runs here, before openHarness, with the folders already loaded above (effectiveFolderOf is a
// hoisted function declaration; chats the migration assigned keep their new folder). One-time: new grants write
// the folder setting only, and the harness still ORs any legacy entry that somehow remains (push-allowlist.ts).
{
	const legacy = loadAllowances(config.dataDir);
	const folders = foldersToMigrate(legacy, (id) => effectiveFolderOf(id));
	if (folders.length > 0) {
		for (const folder of folders) workspaceConfigs[folder] = { ...workspaceConfigs[folder], pushWithoutAsking: true };
		saveWorkspaceConfigs(config.dataDir, workspaceConfigs);
		saveAllowances(config.dataDir, {});
		console.log(`push-allow: migrated ${Object.keys(legacy).length} per-chat allowance(s) to ${folders.length} folder setting(s)`);
	}
}
// Delegate child -> {role,parentId} for the child-chat banner (Card 4E). Loaded before openHarness
// (like chatFolders, BUG-19) because the child-created closure below can run while openHarness
// resumes chats; the role is the spawn spec's agent, recorded alongside the folder registration.
const subagentParents: SubagentParents = loadSubagentParents(config.dataDir, backend);
// Codemode-narrowed markers (Phase 2 guarded restore): declared BEFORE openHarness because the
// registerChildFolder closure below can run while openHarness resumes chats (TDZ otherwise). Server-only.
const narrowed = new CodemodeNarrowedSettings(config.dataDir, backend);
const reviews = new ReviewSettings(config.dataDir, backend);
const thinking = new ThinkingSettings(config.dataDir, backend);
const keepGoing = new KeepGoingSettings(config.dataDir, backend);
const billionContext = new BillionContextSettings(config.dataDir, backend);
const delegates = new DelegateSettings(config.dataDir, backend);
// Conversation index (Arch C C1): filled once at the startup-prune site below and kept
// current at the creation seams, so chatList() never rescans the harness. Declared BEFORE
// openHarness like the settings above, because the registerChildFolder closure can fire
// while openHarness resumes chats (TDZ otherwise). Fill replaces its contents wholesale.
const conversationIndex = new ConversationIndex();
const { harness, root, models, settings: initialSettings, delegateCounts, contextLimits, credentials, secretStore, secretKeys, mcp, runnerUrl, runnerToken, codemodeSandbox, codemodeFunnel } = await openHarness(config, (id) => effectiveFolderOf(id), (id) => scopeFor(effectiveFolderOf(id), workspaceConfigs[effectiveFolderOf(id)]?.scope === "workspace", internetFor(id)), (id) => internetOn(effectiveFolderOf(id)), (childId, parentId, agent) => {
		// D4: a delegate child runs in its parent chat's folder (recorded by conversation id). The child's
		// effective folder is the parent's real folder (shared with the child, which is exactly where the
		// parent's files are), so the child works where the parent works.
		const eff = effectiveFolderOf(parentId);
		if (eff) {
			chatFolders[childId] = eff;
			saveChatFolders(config.dataDir, chatFolders, backend);
		}
		recordSubagentParent(subagentParents, childId, parentId, agent);
		saveSubagentParents(config.dataDir, subagentParents, backend);
		// Index the delegate child as task-owned (it was created with task ownership, so its
		// ConversationRecord.owner is set and it has no fork parent; the spawning chat above is
		// the subagent parent, not a record parent). The startup fill later in this module
		// replaces this with the scanned record when the closure fires during harness resume.
		conversationIndex.add({ id: Number(childId), parentId: null, taskOwned: true });
		// A delegate child of a codemode-narrowed parent starts narrowed too (it inherits the parent's
		// agent, modelTools array included, so the guarded restore must fire for it as well).
		if (narrowed.isNarrowed(parentId)) narrowed.set(childId);
	}, { reviews, thinking, keepGoing, billionContext, delegates });
// Bug E: explicit-stop markers (set on Stop, gate the stranded drain, cleared after a successful
// admission). Server-only — the harness never reads them; backed by the shared chat-state backend.
const explicitStops = new ExplicitStopSettings(config.dataDir, backend);
// Per-chat model overrides (chat-state backend kind "chatModels"). Server-only — the harness never reads them;
// settingsFor overlays the chat's entry on its folder>global settings before applySettings.
const chatModels = new ChatModelSettings(config.dataDir, backend);
const chatState = new ChatStateStore(chatModels, thinking, reviews, keepGoing, billionContext, delegates, explicitStops, narrowed, backend);
// Turn-limit resumes: watches submissions and resumes a run that stopped at Max tool rounds when keep-going
// is on and the progress check passes (src/turn-limit.ts). The voice path keeps its own wait and notice.
const watchTurnLimit = createTurnLimitWatcher({ context, keepGoing, reviews, models });
// Key status for every provider, in one payload (anthropic field kept for older clients).
async function authPayload() {
	const providers: Record<string, Awaited<ReturnType<typeof providerStatus>>> = {};
	for (const id of Object.keys(PROVIDER_SECRET_BY_ID)) providers[id] = await providerStatus(credentials, id, secretKeys[id as keyof typeof secretKeys] ?? false);
	return { type: "auth", anthropic: providers.anthropic, providers };
}
function providerOfMsg(v: unknown): string | undefined {
	// Missing (undefined) stays undefined so callers can fall back (the review handler uses the saved
	// provider, BUG-13); an unrecognised value is "__invalid__", which callers reject.
	return v === undefined ? undefined : typeof v === "string" && isProviderId(v) ? v : "__invalid__";
}
let settings: ChatSettings = initialSettings;
// When an MCP server or portal host appears, disappears or reconnects, re-apply every chat so its switches match.
mcp.onChange = () => void applyToAll(settings).catch(() => {});
// Voice is off unless audio server addresses are set (GUI settings, or the AUDIO_TTS_URL/AUDIO_STT_URL/AUDIO_URL
// env defaults). Audio is handled here, never by the runner, and is not stored. The client is rebuilt when the
// GUI settings change.
function audioUrlsNow() {
	return resolveAudioUrls(loadSavedAudioUrls(config.dataDir), { ttsUrl: config.audioTtsUrl, sttUrl: config.audioSttUrl, legacyUrl: config.audioUrl, ttsEmotion: config.audioTtsEmotion });
}
function makeVoice(): VoiceClient {
	const urls = audioUrlsNow();
	return new VoiceClient({ ttsBaseUrl: urls.ttsUrl, sttBaseUrl: urls.sttUrl, sttModel: config.audioSttModel, ttsModel: config.audioTtsModel, timeoutMs: DEFAULT_TIMEOUT_MS });
}
let voice = makeVoice();
function voiceMessage() {
	return { type: "voice", available: voice.available, ttsAvailable: voice.ttsAvailable, sttAvailable: voice.sttAvailable, maxSpeechChars: MAX_SPEECH_CHARS };
}
const portalStore = new PortalStore(config.dataDir, secretStore);
// One-time import from the old portal volumes when mounted read-only at those paths during the upgrade
// release; no-op otherwise (already imported, or neither source file is present).
const portalImported = portalStore.importLegacy("/portal-state", "/portal-legacy");
if (portalImported) {
	console.log(`portal import: key=${portalImported.keyImported} hosts added=${portalImported.addedHosts.length} skipped=${portalImported.skippedHosts.length}`);
	for (const warning of portalImported.warnings) console.log(`portal import warning: ${warning}`);
}
// The root chat is configured at startup without its own instructions, so apply them here if it has any.
const titles: Titles = loadTitles(config.dataDir, backend);
const chatInstructions: ChatInstructions = loadChatInstructions(config.dataDir, backend);
// Deleted chats are hidden from the sidebar; their stored history is kept (see src/hidden-chats.ts).
const hiddenChats = loadHiddenChats(config.dataDir, backend);
// Scheduled and recurring events (PLAN SE1): persisted rows; the tick below submits due prompts into their chats.
let schedules: ScheduleRecord[] = loadSchedules(config.dataDir);
function schedulesPayload() {
	return { type: "schedules", schedules };
}
// Old copies of AGENTS.md in chat boxes (step 3) are removed; the file is read again for every request instead.
for (const key of Object.keys(chatInstructions)) {
	if (!chatInstructions[key]!.includes(AGENTS_HEADER)) continue;
	const stripped = stripLegacyBlock(chatInstructions[key]!);
	if (stripped) chatInstructions[key] = stripped;
	else delete chatInstructions[key];
	saveChatInstructions(config.dataDir, chatInstructions, backend);
}
// The folder rules (AGENTS.md) as last read. Refreshed before each request in the folder.
const folderRules = new FolderRules(
	{
		read: (folder) => readAgents(folder),
		write: (folder, text) => writeAgents(folder, text),
	},
	loadLegacyRules(config.dataDir),
	(map) => saveLegacyRules(config.dataDir, map),
);
// What the model gets for a chat: its folder's rules (AGENTS.md), then the chat's own text.
function effectiveInstructions(id: unknown): string {
	const key = String(id);
	const folder = folderOf(id);
	return combineInstructions(folder ? folderRules.get(folder) : undefined, chatInstructions[key]);
}
// The workspace location for a chat (always sent, so editing AGENTS.md cannot remove it). Every chat has a
// real folder, so the location names that folder.
function locationFor(id: unknown): string {
	const eff = effectiveFolderOf(id);
	return workspaceLocationText(eff || undefined);
}
// The folder a chat lives in: its chosen folder, or — for a chat with no entry in the map (not enumerated
// by the start-up migration, or created outside the new-chat handler) — its deterministic chat-<id> folder.
function folderOf(id: unknown): string {
	return chatFolders[String(id)] ?? defaultFolderFor(id);
}
// The folder a chat's tools really run in. Every chat has one (see folderOf), so this is the same name;
// callers that mean "effective" keep using it.
function effectiveFolderOf(id: unknown): string {
	return folderOf(id);
}
// Settings a chat really runs with: the global ones, overridden by its folder's workspace config (if any).
function settingsFor(id: unknown, global: ChatSettings = settings, includeChatModel = true): ChatSettings & { warning?: string } {
	const folder = folderOf(id);
	const base = resolveSettings(global, folder ? workspaceConfigs[folder] : undefined, (m, p) => modelInfo(models, m, p));
	if (!includeChatModel) return base;
	return withChatModel(base, chatModels.get(Number(id)), (m, p) => modelInfo(models, m, p));
}
// The model a chat-view payload reports: the effective model (the chat's own override included), plus the
// inherited default (folder, then global) it falls back to. Callers pass the already-resolved effective settings.
function modelPayloadFor(id: unknown, eff: ChatSettings) {
	const inherited = settingsFor(id, settings, false);
	return { provider: providerOf(eff), modelId: eff.modelId, default: { provider: providerOf(inherited), modelId: inherited.modelId } };
}
// A chat's effective internet state: its folder's Internet switch, else off. There is no per-chat override
// any more (the start-up migration folded those into the folder switch); `inherited` stays true so the
// existing reply shape tells the browser the folder switch still decides.
function internetState(id: unknown): { on: boolean; inherited: boolean } {
	return { on: internetFor(id), inherited: true };
}
function internetFor(id: unknown): boolean {
	return workspaceConfigs[folderOf(id)]?.internet === true;
}
// A chat's effective "Allow always" state: its effective folder's pushWithoutAsking (every chat in the folder
// inherits it), or a legacy per-chat entry not yet migrated. This is what the Chat options checkbox shows.
function pushAllowState(id: unknown): boolean {
	const folderOn = workspaceConfigs[effectiveFolderOf(id)]?.pushWithoutAsking === true;
	return effectivePushAllowed(folderOn, loadAllowances(config.dataDir), String(id));
}
// Sets the folder-level "Allow always" for one effective folder and persists it (in-memory copy + file, so the
// harness's per-push disk read and this server agree).
function setFolderPushAllow(folder: string, on: boolean): void {
	workspaceConfigs[folder] = { ...workspaceConfigs[folder], pushWithoutAsking: on };
	saveWorkspaceConfigs(config.dataDir, workspaceConfigs);
}
// Tells every open socket showing a chat in this folder the new state (each socket applies it only to its open chat).
function broadcastPushAllow(folder: string, on: boolean): void {
	for (const conversationId of chatSockets.keys()) {
		if (effectiveFolderOf(conversationId) === folder) broadcastToChat(conversationId, { type: "push-allow", conversationId, on });
	}
}
// Everything applySettings needs for one chat: its effective settings, instructions, folder and MCP switches.
async function applyChat(conv: Conversation, id: unknown, global: ChatSettings = settings) {
	const folder = folderOf(id);
	// A chat with no entry in the folder map (not enumerated by the start-up migration) gets its
	// deterministic chat-<id> folder recorded here and created on the runner (mkdir -p), so chats
	// created outside the new-chat handler — the main chat included — get theirs on first apply.
	// Best effort: a failure leaves the folder missing and the runner refuses file access until a
	// later apply succeeds. Unfiled (chat-<id>) folders retry the mkdir on every apply, as
	// folderless chats did before; the entry stays recorded either way, as the migration left it.
	if (folder && (chatFolders[String(id)] === undefined || isUnfiledFolderName(folder))) {
		if (chatFolders[String(id)] === undefined) {
			chatFolders[String(id)] = folder;
			saveChatFolders(config.dataDir, chatFolders, backend);
		}
		if (!(await makeFolder(folder))) console.error(`runner: could not create folder ${folder} for chat ${String(id)}`);
	}
	const voiceNoTools = isVoiceChat(id) && !voiceToolsOn(folder);
	// REA is opt-in per folder via enabledMcp (like the browser tool): a legacy folder with only disabledMcp
	// does not get it by default, so its tools are added to the disabled list unless explicitly enabled.
	const reaOn = reaEnabledFor(folder) && !voiceNoTools;
	const androidOn = androidEnabledFor(folder) && !voiceNoTools;
	// A folder with no config at all (the usual chat-<id> case) keeps disabled undefined, as a chat with
	// no folder did before; a configured folder computes its list from that config.
	const disabled = voiceNoTools ? mcp.list().map((s) => s.name) : workspaceConfigs[folder] ? mcpDisabledFor(workspaceConfigs[folder], mcp.list().map((s) => s.name)) : undefined;
	// REA/Android are opt-in via enabledMcp: a legacy folder with only disabledMcp does not get them by default,
	// so force-disable each one unless explicitly enabled (mcpDisabledFor already excludes them when enabledMcp is set).
	const disabledMcp = disabled === undefined ? undefined : [...disabled, ...(!reaOn && !disabled.includes(REA_SERVER) && mcp.list().some((s) => s.name === REA_SERVER) ? [REA_SERVER] : []), ...(!androidOn && !disabled.includes(ANDROID_SERVER) && mcp.list().some((s) => s.name === ANDROID_SERVER) ? [ANDROID_SERVER] : [])];
	await applySettings(conv, models, settingsFor(id, global), {
		instructions: effectiveInstructions(id),
		location: locationFor(id),
		cwd: folderPath(folder),
		// Voice chats run with no tools and no MCP servers, whatever the folder allows in the browser.
		disabledMcp,
		noTools: voiceNoTools,
		keepGoing: keepGoing.isOn(Number(id)),
		billionContext: billionContext.isOn(Number(id)),
		delegates: delegates.isOn(Number(id)),
		thinkingLevel: thinking.get(Number(id)) ?? undefined,
		contextLimits,
		// The browser tool needs the folder's Internet switch on (it runs in its own container, so confined chats are safe), and voice chats running without tools never get it.
		browser: internetOn(folder) && !voiceNoTools,
		rea: reaOn,
		android: androidOn,
		codemode: workspaceConfigs[folder]?.codemode === true && !voiceNoTools,
		codemodeFunnel,
		codemodeWasNarrowed: narrowed.isNarrowed(String(id)),
		onCodemodeNarrowed: () => narrowed.set(String(id)),
		onCodemodeRestored: () => narrowed.clear(String(id)),
	});
}
// REA is on only when the folder explicitly lists it in enabledMcp (opt-in, off for legacy folders).
function reaEnabledFor(folder: string): boolean {
	return workspaceConfigs[folder]?.enabledMcp?.includes(REA_SERVER) === true;
}
// Android is on only when the folder explicitly lists it in enabledMcp (opt-in, off for legacy folders).
function androidEnabledFor(folder: string): boolean {
	return workspaceConfigs[folder]?.enabledMcp?.includes(ANDROID_SERVER) === true;
}
// One voice chat per folder, for the OpenAI-compatible API (chat-state backend kind "voiceChats").
let voiceChats: Record<string, string> = loadVoiceChats(config.dataDir, backend);
// A folder's voice chat may use tools only when the folder switches voiceTools on (default off).
function voiceToolsOn(folder: string): boolean {
	return workspaceConfigs[folder]?.voiceTools === true;
}
// The browser tool and sandboxed internet both follow the folder's Internet switch (the legacy Browser
// switch folds into it in workspace-config.ts); confined chats are safe because the browser runs in its
// own container with no workspace volume (browser/server.ts).
function internetOn(folder: string): boolean {
	return workspaceConfigs[folder]?.internet === true;
}
function isVoiceChat(id: unknown): boolean {
	return Object.values(voiceChats).includes(String(id));
}
function knownFolders(): string[] {
	// Only real, user-chosen folders (BUG-01): folderless chats live in chat-<id> folders, which are
	// excluded as unfiled, as are reserved names; neither is a workspace to list.
	return [...new Set(Object.values(chatFolders))].filter((f) => FOLDER_RE.test(f) && !isUnfiledFolderName(f) && !isReservedFolderName(f));
}
// True when a real folder is used by at least one chat (the workspace-config/agents dialogs act on those).
// Unfiled/reserved folders and "" are never valid dialog targets (BUG-01).
function chatUsesFolder(folder: string): boolean {
	return knownFolders().includes(folder);
}
async function voiceChatFor(folder: string): Promise<Conversation> {
	const existing = voiceChats[folder];
	if (existing) {
		const conv = await harness.conversation(existing as unknown as ConversationId, context).catch(() => undefined);
		// The stored chat is gone: a new one replaces it below.
		if (conv) return conv;
	}
	const conv = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
	conversationIndex.add({ id: conv.id, parentId: null, taskOwned: false });
	titles[String(conv.id)] = "Voice";
	saveTitles(config.dataDir, titles, backend);
	chatFolders[String(conv.id)] = folder;
	saveChatFolders(config.dataDir, chatFolders, backend);
	voiceChats[folder] = String(conv.id);
	saveVoiceChats(config.dataDir, voiceChats, backend);
	await applyChat(conv, conv.id);
	return conv;
}
// Runs one request in the folder's voice chat and returns the answer text (or the reason the run ended without one).
async function askVoice(folder: string, text: string): Promise<{ status: number; content: string } | { status: 200; content: string }> {
	const refreshed = await folderRules.refresh(folder);
	const conv = await voiceChatFor(folder);
	if (refreshed.changed) await applyChat(conv, conv.id);
	let submission;
	try {
		submission = await conv.submit({ type: "input", content: text, whenBusy: "reject" }, context);
	} catch (error) {
		if (error instanceof ConversationBusy) return { status: 409, content: "The voice chat for this workspace is busy. Try again when it finishes." };
		throw error;
	}
	const settled = await submission.wait(context);
	if (settled.status === "done") {
		const page = await conv.entries({}, 10, undefined, context);
		const answer = latestAnswer(page.items);
		if (answer) return { status: 200, content: answer };
	}
	const watch = await conv.watch(context);
	try {
		return { status: 200, content: failureNotice(watch.value.docs) ?? "No answer was produced." };
	} finally {
		await watch.stop();
	}
}
// Bearer key check, then /v1/models or /v1/chat/completions. Errors use the OpenAI error shape.
async function handleOpenAi(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, path: string) {
	const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
	const key = bearerKey(req.headers.authorization);
	const record = key ? findApiKey(loadApiKeys(config.dataDir), key) : undefined;
	if (!record) return send(401, errorBody("Invalid or missing API key.", "authentication_error", "invalid_api_key"));
	if (path === "/v1/models") {
		if (req.method !== "GET") return send(405, errorBody("Use GET."));
		return send(200, modelList(knownFolders()));
	}
	if (req.method !== "POST") return send(405, errorBody("Use POST."));
	let raw: string;
	try {
		raw = await readBody(req, MAX_API_BODY);
	} catch {
		return send(413, errorBody("The request is too large."));
	}
	const parsed = parseChatRequest(raw);
	if (!parsed.ok) return send(parsed.status, errorBody(parsed.message, "invalid_request_error", parsed.code));
	if (!knownFolders().includes(parsed.folder)) return send(404, errorBody(`No workspace named ${parsed.folder}.`, "invalid_request_error", "model_not_found"));
	const result = await askVoice(parsed.folder, parsed.text);
	if (result.status !== 200) return send(result.status, errorBody(result.content, "server_error"));
	return send(200, completionBody(parsed.model, result.content));
}
// Always: the workspace location is part of every chat's instructions, even with no instructions of its own.
await applyChat(root, root.id);
const publicDir = join(fileURLToPath(new URL(".", import.meta.url)), "..", "public");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
// Only these files are served. Nothing else under public/ is reachable.
const PUBLIC_FILES = new Set(["index.html", "login.html", "app.js", "login.js", "review-view.js", "keep-going-view.js", "turn-limit-view.js", "billion-context-view.js", "ask-view.js", "voice-view.js", "push-view.js", "markdown-view.js", "chat-order.js", "folder-pins.js", "chat-width.js", "sidebar-view.js", "last-chat.js", "focus-view.js", "scroll-follow.js", "code-selection.js", "ws-url.js", "tool-view.js", "vendor/marked.esm.js", "vendor/purify.es.mjs", "working-view.js", "tab-view.js", "status-view.js", "steer-view.js", "notify-view.js", "agents-count.js", "chat-stats-view.js", "delegate-view.js", "run-view.js", "event-view.js", "block-cache.js", "dock-view.js", "header-view.js", "app.css", "vendor/fonts/inter-latin-wght-normal.woff2", "vendor/fonts/jetbrains-mono-latin-wght-normal.woff2", "toast-view.js", "confirm-view.js", "icons-view.js"]);
// Build id: a hash of the browser files as they are on disk now. It changes when a deploy changes them.
// index.html carries it in <meta name="pdw-build">; the page compares it with the server's (see checkBuild in app.js).
const hash = createHash("sha256");
for (const f of [...PUBLIC_FILES].sort()) hash.update(readFileSync(join(publicDir, f)));
const BUILD_ID = hash.digest("hex").slice(0, 12);

// Only these are reachable without the session cookie: health check, login page and its script.
const OPEN_PATHS = new Set(["/healthz", "/login", "/login.html", "/login.js"]);
const MAX_LOGIN_BODY = 1024;
// 16 MB: a 10 MB voice clip is about 13.4 MB as base64. Only logged-in sockets reach this (verifyClient).
const MAX_WS_MESSAGE = 16 * 1024 * 1024;

// Sign-in guesses per client address: after 5 wrong tokens the address is refused for 15 minutes.
const limiter = new LoginLimiter(5, 15 * 60_000);
// Set SECURE_COOKIES=1 when served over HTTPS (for example behind a TLS proxy).
const SECURE = process.env.SECURE_COOKIES === "1" ? "; Secure" : "";
const sessionCookie = (value: string, maxAge?: number) =>
	`${SESSION_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/${maxAge === undefined ? "" : `; Max-Age=${maxAge}`}${SECURE}`;

function clientKey(req: import("node:http").IncomingMessage): string {
	// Behind a proxy every client shares the proxy's address, so the login/reauth limits would be one
	// shared bucket (BUG-21). X-Forwarded-For is believed only when TRUST_PROXY=1 AND the direct peer is
	// in TRUSTED_PROXY_CIDRS (Report 3 bug 5): with the app port published, trusting the header from any
	// peer let a direct client rotate it and never share a bucket. Otherwise the socket IP is the key.
	return proxyClientKey({
		trustProxy: config.trustProxy,
		trustedProxyCidrs: config.trustedProxyCidrs,
		forwardedFor: req.headers["x-forwarded-for"],
		peer: req.socket.remoteAddress,
	});
}

// Browser-facing error: the full error goes to the log under a reference id; the client sees only the id.
/** Message for the browser. Config errors (PortalConfigError) are safe to show; anything else gets a generic reference. */
function userMessage(error: unknown): string {
	if (error instanceof PortalConfigError) return error.message;
	return publicError(error);
}

function publicError(error: unknown): string {
	const ref = errorRef();
	console.error(`error ${ref}:`, error);
	return `Something went wrong (ref ${ref}).`;
}

async function readBody(req: import("node:http").IncomingMessage, limit = MAX_LOGIN_BODY): Promise<string> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		size += (chunk as Buffer).length;
		if (size > limit) throw new Error("body too large");
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}

const server = createServer(async (req, res) => {
	for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
	const url = new URL(req.url ?? "/", "http://localhost");
	if (url.pathname === "/healthz") {
		res.writeHead(200, { "content-type": "text/plain" }).end("ok");
		return;
	}
	// Home Assistant (OpenAI-compatible API). Uses its own API key, not the login cookie; see docs/HOME-ASSISTANT.md.
	if (url.pathname === "/v1/models" || url.pathname === "/v1/chat/completions") {
		await handleOpenAi(req, res, url.pathname).catch((error) => {
			if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify(errorBody(publicError(error), "server_error")));
		});
		return;
	}
	if (url.pathname === "/login" && req.method === "POST") {
		// The attempt is counted before the body is read, so parallel requests cannot bypass the limit.
		const key = clientKey(req);
		const wait = limiter.begin(key);
		if (wait > 0) {
			res.writeHead(429, { "content-type": "application/json", "retry-after": String(wait) })
				.end(JSON.stringify({ ok: false, error: "too many attempts" }));
			return;
		}
		try {
			const body = JSON.parse(await readBody(req));
			const given = typeof body?.token === "string" ? body.token : "";
			if (!tokenMatches(given, accessToken)) {
				res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ ok: false }));
				return;
			}
			limiter.succeeded(key);
			res.writeHead(200, {
				"content-type": "application/json",
				"set-cookie": sessionCookie(sessionValue(accessToken)),
			}).end(JSON.stringify({ ok: true }));
		} catch (error) {
			if (error instanceof Error && error.message === "body too large") res.writeHead(413).end();
			else res.writeHead(400).end();
		}
		return;
	}
	if (url.pathname === "/logout" && req.method === "POST") {
		res.writeHead(204, { "set-cookie": sessionCookie("", 0) }).end();
		return;
	}
	const name = url.pathname === "/" ? "index.html" : url.pathname === "/login" ? "login.html" : url.pathname.slice(1);
	const open = OPEN_PATHS.has(url.pathname);
	if (!open && !isAuthed(req.headers.cookie, accessToken)) {
		// Browser page requests go to the login page; anything else gets a bare 401.
		if (req.method === "GET" && !url.pathname.includes(".") || url.pathname === "/") {
			res.writeHead(302, { location: "/login" }).end();
		} else {
			res.writeHead(401).end("unauthorized");
		}
		return;
	}
	if (url.pathname.startsWith("/upload/") && req.method === "POST") {
		await handleStage(req, res, url).catch((error) => {
			if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: publicError(error) }));
		});
		return;
	}
	if (url.pathname === "/upload" && req.method === "POST") {
		await handleUpload(req, res, url).catch((error) => {
			if (!res.headersSent) {
				res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: publicError(error) }));
			}
		});
		return;
	}
	if (!PUBLIC_FILES.has(name)) return void res.writeHead(404).end("not found");
	try {
		let body: string | Buffer = await readFile(join(publicDir, name));
		if (name === "index.html") body = body.toString("utf8").replace('content="__BUILD__"', `content="${BUILD_ID}"`);
		// no-cache: the browser must check with the server before reusing a page or script. Without it a stale
		// index.html or app.js can keep running after a deploy (the settings form then looks broken).
		res.writeHead(200, { "content-type": TYPES[extname(name)] ?? "application/octet-stream", "cache-control": "no-cache" }).end(body);
	} catch {
		res.writeHead(404).end("not found");
	}
});

// Model list, current settings and the limits for the current model, for the browser's settings bar.
function settingsPayload() {
	const info = modelInfo(models, settings.modelId, providerOf(settings));
	const urls = audioUrlsNow();
	return { type: "settings", settings, models: listModels(models), contextWindow: info?.contextWindow ?? 0, gitRemoteUrl: loadGitRemote(config.dataDir) || config.gitRemoteUrl, ttsUrl: urls.ttsUrl, sttUrl: urls.sttUrl, ttsEmotion: urls.ttsEmotion, version: config.version, gitSha: config.gitSha };
}

// Every chat, following the cursor past the 200-row page size (review F10: the list used to stop at 200).
async function allConversations(): Promise<ConversationRecord[]> {
	return collectPages<ConversationRecord, Cursor>((cursor) =>
		harness.commit(async (tx) => tx.scanConversations({}, 200, cursor), context));
}

// All chats in the harness, with titles and the fork parent. The root chat is listed too.
// granted lists the folders whose tools have a secret grant (the sidebar shows a badge for them).
let folderPins: string[] = loadFolderPins(config.dataDir);

// Card 4D: per-chat last-activity stamps (chatList updatedAt), stamped on submit/fork/new and on
// the working->idle edge, saved debounced (trailing ~1s) so a burst of stamps is one write.
let chatActivity: ChatActivity = loadChatActivity(config.dataDir, backend);
// Bug H: one startup prune of both per-chat maps, anchored here (after openHarness ran above, so
// no onChildCreated resume race) and fail-open. The keep-set is every known conversation id —
// hidden and task-owned chats included — so only hard-gone ids drop. Saves only when changed.
try {
	// Arch C C1: the same scan that builds the prune keep-set also fills the conversation
	// index (harness records translated by the index: parent.conversationId -> parentId,
	// owner present -> taskOwned). This is the one startup scan; chatList() reads the index
	// from here on and the creation seams keep it current, so no per-call scan remains.
	const scanned = await allConversations();
	conversationIndex.fillFromRecords(scanned);
	const known = new Set(scanned.map((r) => String(r.id)));
	const activityChanged = pruneChatActivity(chatActivity, known);
	const parentsChanged = pruneSubagentParents(subagentParents, known);
	if (activityChanged) {
		try {
			saveChatActivity(config.dataDir, chatActivity, backend);
		} catch (error) {
			console.error("chat activity prune save failed:", error);
		}
	}
	if (parentsChanged) {
		try {
			saveSubagentParents(config.dataDir, subagentParents, backend);
		} catch (error) {
			console.error("subagent parents prune save failed:", error);
		}
	}
} catch (error) {
	console.error("chat map startup prune failed:", error);
}
let activitySaveTimer: ReturnType<typeof setTimeout> | undefined;
function saveActivity(): void {
	if (activitySaveTimer) clearTimeout(activitySaveTimer);
	activitySaveTimer = setTimeout(() => {
		activitySaveTimer = undefined;
		try {
			saveChatActivity(config.dataDir, chatActivity, backend);
		} catch (error) {
			console.error("chat activity save failed:", error);
		}
	}, 1000);
	activitySaveTimer.unref?.();
}
function stampActivity(id: string | number): void {
	stampChatActivity(chatActivity, id);
	saveActivity();
}

// Working state for every chat (the sidebar indicator), tracked server-side from pi.live in one global
// tracker shared by all sockets (SWI1 decision in NOTES). chatList() refreshes the watch set; flips are
// broadcast to every socket as their boolean edge happens, not only when the list is re-sent.
let workingTracker: WorkingTracker;
workingTracker = new WorkingTracker(
	{
		watchDoc: (id) => harness.watchDoc(LiveDoc, id, context),
		snapshotLive: (id) => harness.snapshot(LiveDoc, id, context),
	},
	(working, attention) => {
		const payload = JSON.stringify({ type: "chats-working", working, attention, failed: workingTracker.failedMap() });
		for (const client of wss.clients) if (client.readyState === client.OPEN) client.send(payload);
	},
	{ onIdle: (id) => stampActivity(id) },
);

// Visible-id key of the last workingTracker.refresh() this server issued, plus the id set
// it covered. WorkingTracker exposes no coverage probe (label() returns null for both a
// tracked-idle chat and an untracked one), so the server tracks the last-refreshed set
// itself: chatList() refreshes only when the visible key changes or some visible id was
// not in the last-refreshed set (the starvation guard — a newly indexed chat can never be
// skipped just because the key happened to match some earlier state).
let lastWorkingRefreshKey: string | undefined;
let lastWorkingRefreshIds = new Set<number>();

// Sidebar rows derived synchronously from the conversation index: identity from the index,
// title/folder/activity/working/failed from the existing in-memory maps at read time (no
// index mutation on rename/stamp/submit-title). No scan and no tracker refresh here —
// chatList() refreshes (gated) before calling this, and the folder-order/pin handlers use
// it directly for their used-folder set so they send chatList only once.
function chatRows(): { id: number; title: string; parentId?: number; folder: string; working: string | null; updatedAt: number | null; failed: string | null }[] {
	const failedById = workingTracker.failedMap();
	// Task-owned delegate children stay out of the sidebar but remain openable by id (D7).
	return conversationIndex.all()
		.filter((r) => !hiddenChats.has(String(r.id)) && !r.taskOwned)
		.map((r) => ({
			id: r.id,
			title: titles[String(r.id)] ?? (r.id === root.id ? "Main chat" : "Chat"),
			parentId: r.parentId ?? undefined,
			folder: folderOf(r.id),
			working: workingTracker.label(r.id),
			updatedAt: chatActivity[String(r.id)] ?? null,
			failed: failedById[String(r.id)] ?? null,
		}));
}

async function chatList(): Promise<{ type: "chats"; chats: { id: number; title: string; parentId?: number; folder: string; working: string | null; updatedAt: number | null; failed: string | null }[]; granted: string[]; pinned: string[]; mainId: number; attention: AttentionMap }> {
	const visibleIds = conversationIndex.all()
		.filter((r) => !hiddenChats.has(String(r.id)) && !r.taskOwned)
		.map((r) => r.id);
	const key = visibleIds.join(",");
	if (lastWorkingRefreshKey !== key || visibleIds.some((id) => !lastWorkingRefreshIds.has(id))) {
		await workingTracker.refresh(visibleIds);
		lastWorkingRefreshKey = key;
		lastWorkingRefreshIds = new Set(visibleIds);
	}
	const chats = chatRows();
	// Fresh disk read every call, kept deliberately (small, fail-closed): the harness reads
	// grants from disk on every enforcement check, so caching the badge alone would desync.
	const grants = loadGrants(config.dataDir);
	const granted = Object.keys(grants).filter((f) => grants[f]?.includes(GITHUB_TOKEN_SECRET));
	return { type: "chats", chats, granted, pinned: folderPins, mainId: root.id, attention: workingTracker.attentionMap() };
}

// Creates /workspace/<name> on the runner (mkdir -p). Returns false when the runner refuses or cannot be reached.
async function readAgents(name: string) {
	const env = new RemoteExecutionEnv(runnerUrl, runnerToken, WORKSPACE_ROOT);
	try {
		return await readFolderAgents(env, folderPath(name), context);
	} catch {
		return { error: "Could not reach the runner." } as const;
	}
}
// Creates the folder's AGENTS.md with the workspace location, only when the folder has none. An existing file is never
// overwritten. False when the runner refused or could not be reached.
async function ensureAgentsFile(name: string): Promise<boolean> {
	const env = new RemoteExecutionEnv(runnerUrl, runnerToken, WORKSPACE_ROOT);
	try {
		const probe = await env.exec(["test", "-e", AGENTS_FILE], { cwd: folderPath(name) }, context);
		if (!probe.ok) return false;
		if (probe.value.exitCode === 0) return true;
		return (await env.writeFile(`${folderPath(name)}/${AGENTS_FILE}`, newAgentsFileText(name), context)).ok;
	} catch {
		return false;
	}
}
// Writes the folder's AGENTS.md on the runner. False when it was refused or the runner could not be reached.
async function writeAgents(name: string, text: string): Promise<boolean> {
	const env = new RemoteExecutionEnv(runnerUrl, runnerToken, WORKSPACE_ROOT);
	try {
		return (await env.writeFile(`${folderPath(name)}/${AGENTS_FILE}`, text, context)).ok;
	} catch {
		return false;
	}
}

// Where an upload goes: ?folder=<name> (a workspace that a chat uses) or ?chat=<id> (that chat's folder;
// every chat has one, its own chat-<id> folder when it has no chosen folder). Returns the directory or an error.
function uploadDir(url: URL): { dir: string } | { status: number; error: string } {
	const folder = url.searchParams.get("folder");
	const chat = url.searchParams.get("chat");
	if (folder !== null) {
		if (!knownFolders().includes(folder)) return { status: 404, error: `No workspace named ${folder}.` };
		return { dir: folderPath(folder) };
	}
	if (chat !== null) {
		if (!/^\d+$/.test(chat)) return { status: 400, error: "Unknown chat." };
		return { dir: folderPath(folderOf(chat)) };
	}
	return { status: 400, error: "Say which workspace or chat the file is for." };
}

// POST /upload?folder=<name> or ?chat=<id>, raw file bytes as the body, file name in x-file-name (URL-encoded).
// Saves under a safe name; a name that is taken gets -2, -3, ... The runner picks the name and streams the bytes to disk,
// so the app never holds a whole file and there is no size limit here (the disk is the limit).
async function handleUpload(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL) {
	const target = uploadDir(url);
	if ("error" in target) {
		req.resume();
		return void res.writeHead(target.status, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: target.error }));
	}
	if (Number(req.headers["content-length"] ?? 0) > UPLOAD_MAX_BYTES) {
		req.resume();
		return void res.writeHead(413, { "content-type": "application/json", connection: "close" }).end(JSON.stringify({ ok: false, error: "The file is larger than 1 GiB." }));
	}
	let decoded: string;
	try {
		decoded = decodeURIComponent(String(req.headers["x-file-name"] ?? ""));
	} catch {
		decoded = "";
	}
	// A folder upload sends x-relative-path (folder parts, then the file name). Folders are created on the runner.
	const relative = req.headers["x-relative-path"] !== undefined;
	let parts: string[] | undefined;
	if (relative) {
		let relPath = "";
		try {
			relPath = decodeURIComponent(String(req.headers["x-relative-path"]));
		} catch {
			relPath = "";
		}
		parts = sanitizeRelativePath(relPath);
	} else {
		const name = sanitizeUploadName(decoded);
		parts = name === undefined ? undefined : [name];
	}
	if (parts === undefined) {
		req.resume();
		return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "File name is missing." }));
	}
	const name = parts[parts.length - 1]!;
	const folders = parts.slice(0, -1).map((part) => `/${part}`).join("");
	// A staged upload goes under the staging folder, one attempt only (a name is never renamed inside staging).
	const stageHeader = req.headers["x-staging-id"];
	let base = target.dir;
	let tries = UPLOAD_MAX_TRIES;
	if (stageHeader !== undefined) {
		if (typeof stageHeader !== "string" || !STAGE_ID_RE.test(stageHeader) || !relative) {
			req.resume();
			return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "Staged uploads need a folder." }));
		}
		base = `${target.dir}/${STAGING_DIR}/${stageHeader}`;
		tries = 1;
	}
	// The body streams straight through to the runner, which tries the names itself (x-upload-tries) and never overwrites.
	const path = `${base}${folders}/${name}`;
	let r: Response;
	const limit = uploadLimit();
	// Feed the request into the limiting stream (BUG-08: pipeline(req, stream, callback) treated the
	// callback as a stream stage and rejected on every upload). Request/stream errors surface through the
	// fetch below; the noop error listener keeps a stream 'error' event from crashing the process.
	req.pipe(limit.stream);
	req.on("error", () => limit.stream.destroy());
	limit.stream.on("error", () => {});
	try {
		r = await fetch(`${runnerUrl}/v1/upload`, {
			method: "POST",
			duplex: "half",
			headers: { authorization: `Bearer ${runnerToken}`, "x-upload-path": path, "x-upload-tries": String(tries), "content-type": "application/octet-stream" },
			body: Readable.toWeb(limit.stream) as ReadableStream,
		} as RequestInit & { duplex: "half" });
	} catch {
		if (limit.exceeded()) return void res.writeHead(413, { "content-type": "application/json", connection: "close" }).end(JSON.stringify({ ok: false, error: "The file is larger than 1 GiB." }));
		return void res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "Could not reach the runner." }));
	}
	if (r.status === 409) {
		return void res.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: tries === 1 ? "A file with that path is already in this upload." : "Too many files with that name." }));
	}
	if (!r.ok) return void res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "The runner refused the file." }));
	const reply = (await r.json()) as { name: string; path: string };
	return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, name: reply.name, path: reply.path }));
}

// Folder staging: /upload/start (new id), /upload/commit (move the folder into place), /upload/cancel (delete it).
async function handleStage(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL) {
	const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
	await readBody(req, MAX_LOGIN_BODY).catch(() => undefined);
	const target = uploadDir(url);
	if ("error" in target) return send(target.status, { ok: false, error: target.error });
	const id = url.pathname === "/upload/start" ? newStageId((n) => randomBytes(n)) : url.searchParams.get("id") ?? "";
	if (url.pathname === "/upload/start") return send(200, { ok: true, id });
	if (!STAGE_ID_RE.test(id)) return send(400, { ok: false, error: "Unknown upload." });
	if (url.pathname === "/upload/cancel") {
		const r = await runnerStage("/v1/stage/discard", { path: `${target.dir}/${STAGING_DIR}/${id}` });
		return send(r.ok ? 200 : 502, r.ok ? { ok: true } : { ok: false, error: "Could not remove the upload." });
	}
	if (url.pathname === "/upload/commit") {
		// The folder name is sanitized the same way as its files' paths, so both land under one name.
		const top = sanitizeUploadName(url.searchParams.get("top") ?? "");
		if (top === undefined) return send(400, { ok: false, error: "Unknown folder name." });
		const r = await runnerStage("/v1/stage/commit", { staging: `${target.dir}/${STAGING_DIR}/${id}/${top}`, dir: target.dir, name: top });
		if (!r.ok) return send(r.status ?? 502, { ok: false, error: r.error ?? "Could not save the folder." });
		return send(200, { ok: true, name: r.name, path: r.path });
	}
	return send(404, { ok: false, error: "not found" });
}

// Calls a staging route on the runner. Returns the runner's JSON, or a 502-style failure when it cannot be reached.
async function runnerStage(route: string, body: unknown): Promise<{ ok: boolean; status?: number; error?: string; name?: string; path?: string }> {
	try {
		const r = await fetch(`${runnerUrl}${route}`, {
			method: "POST",
			headers: { authorization: `Bearer ${runnerToken}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		const data = (await r.json().catch(() => ({ ok: false }))) as { ok?: boolean; status?: number; error?: string; name?: string; path?: string };
		return { ok: r.ok && data.ok === true, status: data.status, error: data.error, name: data.name, path: data.path };
	} catch {
		return { ok: false, status: 502, error: "Could not reach the runner." };
	}
}

async function makeFolder(name: string): Promise<boolean> {
	try {
		const env = new RemoteExecutionEnv(runnerUrl, runnerToken, WORKSPACE_ROOT);
		const result = await env.exec(["mkdir", "-p", "--", name], { cwd: WORKSPACE_ROOT }, context);
		return result.ok && result.value.exitCode === 0;
	} catch {
		return false;
	}
}

// Deletes /workspace/<name> and everything in it on the runner. False when the runner refused or cannot be reached.
async function deleteFolderOnRunner(name: string): Promise<boolean> {
	try {
		const r = await fetch(`${runnerUrl}/v1/folder/delete`, {
			method: "POST",
			headers: { authorization: `Bearer ${runnerToken}`, "content-type": "application/json" },
			body: JSON.stringify({ folder: name }),
		});
		const data = (await r.json().catch(() => ({ ok: false }))) as { ok?: boolean };
		return r.ok && data.ok === true;
	} catch {
		return false;
	}
}

// Renames /workspace/<name> to /workspace/<newName> on the runner. False when the runner refused or cannot be reached.
async function renameFolderOnRunner(name: string, newName: string): Promise<boolean> {
	try {
		const r = await fetch(`${runnerUrl}/v1/folder/rename`, {
			method: "POST",
			headers: { authorization: `Bearer ${runnerToken}`, "content-type": "application/json" },
			body: JSON.stringify({ folder: name, newFolder: newName }),
		});
		const data = (await r.json().catch(() => ({ ok: false }))) as { ok?: boolean };
		return r.ok && data.ok === true;
	} catch {
		return false;
	}
}

// The workspace view: its instructions, its config (only the fields it sets), what those resolve to, and the MCP servers.
async function workspaceReply(folder: string) {
	const chats = Object.values(chatFolders).filter((f) => f === folder).length;
	const cfg = workspaceConfigs[folder] ?? {};
	const sample = Object.keys(chatFolders).find((id) => chatFolders[id] === folder);
	const effective = settingsFor(sample ?? "", settings, false);
	return {
		type: "workspace",
		folder,
		chats,
		config: cfg,
		effective: { provider: providerOf(effective), modelId: effective.modelId, contextLimit: effective.contextLimit, maxTurns: effective.maxTurns },
		warning: effective.warning ?? null,
		voiceTools: cfg.voiceTools === true,
		codemode: cfg.codemode === true,
		scope: cfg.scope ?? "folder",
		internet: cfg.internet === true,
		// The portal's own entry only holds the connection; switches are on its ssh-<host> entries.
		mcp: mcp.list().filter((s) => s.name !== PORTAL_SERVER).map((s) => ({ name: s.name, kind: s.kind, state: s.state, disabled: mcpDisabledFor(cfg, mcp.list().map((x) => x.name)).includes(s.name) })),
	};
}

// Reads the folder's AGENTS.md now. Returns an error message when it could not be read.
async function refreshFolder(folder: string): Promise<string | undefined> {
	const result = await folderRules.refresh(folder);
	return result.error;
}

// Re-applies instructions to every chat in one folder (after its rules change).
async function applyFolder(folder: string) {
	for (const [id, f] of Object.entries(chatFolders)) {
		if (f !== folder) continue;
		const conv = await harness.conversation(id as unknown as ConversationId, context);
		if (conv) await applyChat(conv, id);
	}
}

// Applies the saved settings to every chat, so a model or limit change covers all of them.
async function applyToAll(next: ChatSettings) {
	const records = await allConversations();
	for (const r of records) {
		const conv = await harness.conversation(r.id, context);
		if (conv) await applyChat(conv, r.id, next);
	}
}

// WebSocket: the server pushes the full view of the open chat on every change. Each socket has one open chat.
// Failed re-entries of the app token, per address (same limit as the login form: 5 tries, then 15 minutes).
const reauthLimiter = new LoginLimiter(5, 15 * 60_000);
// Ping interval for open WebSockets (see the keepalive in the connection handler).
const WS_PING_MS = Number(process.env.WS_PING_MS ?? 25_000);
// Arch D1: coalesce shared-view flushes per chat to at most one per 100ms (registry-side;
// a joiner's own initial build in openChat is exempt and stays immediate).
const VIEW_COALESCE_MS = 100;
const wss = new WebSocketServer({
	server,
	path: "/ws",
	maxPayload: MAX_WS_MESSAGE,
	// Arch D2: per-message deflate with context takeover deliberately ON — the *NoContextTakeover keys are
	// omitted on purpose, so successive near-identical ~43KB views compress against the prior window.
	// Threshold 1024 is the ws default; level 3 costs about half the CPU of 6
	// on repeated-key JSON.
	perMessageDeflate: {
		threshold: 1024,
		concurrencyLimit: 4,
		zlibDeflateOptions: { level: 3, memLevel: 8 },
	},
	// Cross-site WebSocket hijacking: a browser page from another origin sends its own Origin header, so refuse it.
	verifyClient: ({ req }: { req: import("node:http").IncomingMessage }) =>
		originAllowed(req.headers.origin, req.headers.host) && isAuthed(req.headers.cookie, accessToken),
});
// Open sockets per chat (conversation id), so a change made in one tab reaches the other tabs showing that chat.
const chatSockets = new Map<string, Set<WebSocket>>();
// Arch A view measurements: builds and sends are counted per chat in memory (no disk reads added);
// once a minute each streaming chat gets one log line and the counters reset.
const viewMetrics = new ViewMetrics();
setInterval(() => {
	for (const row of viewMetrics.snapshotAndReset(60)) {
		if (row.views > 0) console.log(`view-metrics chat=${row.chatId} views=${row.views} viewsPerSec=${row.viewsPerSec.toFixed(1)} entries=${row.entries} bytesAvg=${Math.round(row.avgBytes)} bytesMax=${row.maxBytes} buildMsAvg=${row.avgBuildMs.toFixed(1)} buildMsMax=${row.maxBuildMs.toFixed(1)} stringifyMsAvg=${row.avgStringifyMs.toFixed(1)} sockets=${chatSockets.get(row.chatId)?.size ?? 0}`);
	}
}, 60_000).unref();
function broadcastToChat(conversationId: string, payload: unknown): void {
	for (const socket of chatSockets.get(conversationId) ?? []) if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
}
function leaveChat(conversationId: string | undefined, socket: WebSocket): void {
	if (conversationId === undefined) return;
	const members = chatSockets.get(conversationId);
	members?.delete(socket);
	if (members?.size === 0) chatSockets.delete(conversationId);
}
// Arch C3b: one shared watch per chat for all viewing sockets (src/shared-chat-watch.ts), so an
// update is built, stringified, sent-counted and drained once and fanned out to every socket
// showing the chat. openChat records the chat's Conversation here before acquiring, so the
// start adapter can create the chat's single conversation watch without a harness lookup; the entry is dropped
// when that watch stops (identity-checked, so a newer joiner's handle is never evicted).
const watchConversations = new Map<string, Conversation>();
// buildText hands its stringify time to deliver through this map: the registry calls buildText
// then deliver synchronously back to back, so the pairing cannot interleave.
const fanoutStringifyMs = new Map<string, number>();
// Footer statistics (cost, tokens, cache, context fill) from the view's pi.usage ledger + window.
function statsForConversation(conv: Conversation) {
	return (view: { docs?: Record<string, unknown>; entries?: readonly StatsEntry[] }) => {
		const eff = settingsFor(conv.id);
		const info = modelInfo(models, eff.modelId, eff.provider);
		return chatStats(view.docs, view.entries, eff.contextLimit, info?.contextWindow ?? 0);
	};
}
// A queued input stranded in pi.inbox with no live run (its run failed or turn-limited after
// the input queued; pi-durable's default afterFailedRun "keep" leaves it there) never places
// at a boundary — nothing is coming, so user messages and delegate reports alike would sit in
// the queue forever. Submit a continue when we see one: it places queued items first and
// starts a run on them, so the agent receives them. Busy races reject with ConversationBusy
// and are ignored. For streaming updates the registry's per-chat drain guard replaces the old
// per-socket in-flight guard, so this runs at most once at a time per chat; the initial-open
// call below still fires (and forgets) it per joining socket, as before.
async function drainStrandedQueued(conv: Conversation, docs: Record<string, unknown> | undefined): Promise<void> {
	if (!hasStrandedQueuedMessage(docs, explicitStops.isStopped(conv.id))) return;
	await conv.submit({ type: "continue" }, context).catch(() => {});
}
const sharedChatWatches = new SharedChatWatchRegistry<ConversationWatch["value"], WebSocket>({
	coalesceMs: VIEW_COALESCE_MS,
	start(chatId, onValue) {
		// Normally recorded by openChat before acquire; a joiner queued behind a stopping
		// watch can have that entry evicted by the dying handle's stop (same Conversation
		// instance, e.g. root reconnects), so start() falls back to a harness lookup.
		let conv = watchConversations.get(chatId);
		// Identity-checked eviction so a failed start cannot leak a stale Conversation
		// (the registry never calls handle.stop on a pure start failure).
		const evictIfOurs = () => {
			if (conv !== undefined && watchConversations.get(chatId) === conv) watchConversations.delete(chatId);
		};
		let watch: ConversationWatch | undefined = undefined;
		let stopped = false;
		let startPromise: Promise<void> | undefined = undefined;
		let stopPromise: Promise<void> | undefined = undefined;
		const handle: SharedWatchHandle<ConversationWatch["value"]> = {
			get value() {
				if (watch === undefined) throw new Error(`shared chat watch ${chatId} has no value yet`);
				return watch.value;
			},
			start: () => {
				startPromise ??= (async () => {
					let conversation = conv;
					if (conversation === undefined) {
						const lookedUp = await harness.conversation(chatId as unknown as ConversationId, context);
						if (lookedUp === undefined) throw new Error(`shared chat watch ${chatId} has no conversation`);
						conversation = lookedUp;
						conv = lookedUp;
						watchConversations.set(chatId, lookedUp);
					}
					const created = await conversation.watch(context).catch((error) => { evictIfOurs(); throw error; });
					watch = created;
					try {
						created.start(async (call) => {
							if (stopped) return;
							if (call.kind === "value") {
								onValue(call.value);
								return;
							}
							// A failed call keeps the last value (handle.value) and carries no
							// view to build: fan the generic error to the chat's sockets once,
							// as the old per-socket callback did per socket.
							const text = JSON.stringify({ type: "error", message: publicError(call) });
							for (const target of [...(chatSockets.get(chatId) ?? [])]) {
								if (target.readyState !== target.OPEN) continue;
								try {
									target.send(text);
								} catch {
									// One dying socket must not stop the fan-out (or end the shared watch via a listener throw).
								}
							}
						});
					} catch (error) {
						// The registry never stops a failed-start handle, so clean up here
						// before rejecting: stop the just-created watch ourselves.
						stopped = true;
						await created.stop().catch(() => undefined);
						evictIfOurs();
						throw error;
					}
				})();
				return startPromise;
			},
			stop: () => {
				stopped = true;
				stopPromise ??= (async () => {
					if (startPromise !== undefined) await startPromise.catch(() => undefined);
					try {
						if (watch !== undefined) await watch.stop();
					} finally {
						evictIfOurs();
					}
				})();
				return stopPromise;
			},
		};
		return handle;
	},
	buildText(chatId, value) {
		const conv = watchConversations.get(chatId);
		if (conv === undefined) throw new Error(`shared chat watch ${chatId} has no conversation`);
		const eff = settingsFor(conv.id);
		const buildStartedAt = performance.now();
		const payload = buildViewPayload(conv, value, eff, statsForConversation(conv));
		viewMetrics.recordBuild(chatId, performance.now() - buildStartedAt, value.entries.length);
		const stringifyStartedAt = performance.now();
		const text = JSON.stringify(payload);
		fanoutStringifyMs.set(chatId, performance.now() - stringifyStartedAt);
		return text;
	},
	deliver(chatId, text, _subscribers) {
		const stringifyMs = fanoutStringifyMs.get(chatId) ?? 0;
		fanoutStringifyMs.delete(chatId);
		viewMetrics.recordSent(chatId, Buffer.byteLength(text), stringifyMs);
		for (const target of [...(chatSockets.get(chatId) ?? [])]) {
			if (target.readyState !== target.OPEN) continue;
			try {
				target.send(text);
			} catch {
				// One dying socket must not stop the fan-out to the others.
			}
		}
	},
	drain(chatId, value) {
		const conv = watchConversations.get(chatId);
		if (conv === undefined) return Promise.resolve();
		return drainStrandedQueued(conv, value.docs);
	},
	onError(chatId, error) {
		console.error(`shared chat watch ${chatId} failed:`, error);
	},
});
function broadcastSchedules(): void {
	const payload = JSON.stringify(schedulesPayload());
	for (const client of wss.clients) if (client.readyState === client.OPEN) client.send(payload);
}
// Drops every schedule for the given chats (BUG-07): a deleted/hidden chat's schedules must not keep
// firing (the tick submits into the hidden chat and spends tokens nobody sees). Persists + notifies.
function removeSchedulesFor(chatIds: Set<string>): void {
	if (chatIds.size === 0) return;
	const next = schedules.filter((r) => !chatIds.has(r.chatId));
	if (next.length === schedules.length) return;
	schedules = next;
	saveSchedules(config.dataDir, schedules);
	broadcastSchedules();
}
// Bug H: drop the given chats' entries from the per-chat maps at delete time (chat delete +
// folder delete), key-only: a surviving child keeps the entry that points at a soft-hidden
// parent (see removeSubagentParents). Arch B5a: titles, chatInstructions, chatFolders and
// voiceChats (by value) go too, so no later whole-map save can resurrect a deleted chat.
// Saves immediately, only for a map that changed, each in its own try/catch so a save failure
// can never fail the delete; even then every pending whole-map save persists these same pruned
// in-memory maps, so a removed id cannot resurrect.
function pruneChatMapsFor(chatIds: Set<string>): void {
	if (chatIds.size === 0) return;
	// Arch C C1: tombstone the deleted ids in the conversation index too, so a late add
	// cannot resurrect them here; both delete handlers (chat + folder) funnel through here.
	for (const id of chatIds) conversationIndex.tombstone(Number(id));
	chatState.forget(chatIds);
	const activityChanged = removeChatActivity(chatActivity, chatIds);
	const parentsChanged = removeSubagentParents(subagentParents, chatIds);
	let titlesChanged = false;
	let chatInstructionsChanged = false;
	let chatFoldersChanged = false;
	let voiceChatsChanged = false;
	for (const id of chatIds) {
		if (id in titles) {
			delete titles[id];
			titlesChanged = true;
		}
		if (id in chatInstructions) {
			delete chatInstructions[id];
			chatInstructionsChanged = true;
		}
		if (id in chatFolders) {
			delete chatFolders[id];
			chatFoldersChanged = true;
		}
	}
	for (const [folder, voiceId] of Object.entries(voiceChats)) {
		if (chatIds.has(voiceId)) {
			delete voiceChats[folder];
			voiceChatsChanged = true;
		}
	}
	if (activityChanged) {
		try {
			saveChatActivity(config.dataDir, chatActivity, backend);
		} catch (error) {
			console.error("chat activity save failed:", error);
		}
	}
	if (parentsChanged) {
		try {
			saveSubagentParents(config.dataDir, subagentParents, backend);
		} catch (error) {
			console.error("subagent parents save failed:", error);
		}
	}
	if (titlesChanged) {
		try {
			saveTitles(config.dataDir, titles, backend);
		} catch (error) {
			console.error("titles save failed:", error);
		}
	}
	if (chatInstructionsChanged) {
		try {
			saveChatInstructions(config.dataDir, chatInstructions, backend);
		} catch (error) {
			console.error("chat instructions save failed:", error);
		}
	}
	if (chatFoldersChanged) {
		try {
			saveChatFolders(config.dataDir, chatFolders, backend);
		} catch (error) {
			console.error("chat folders save failed:", error);
		}
	}
	if (voiceChatsChanged) {
		try {
			saveVoiceChats(config.dataDir, voiceChats, backend);
		} catch (error) {
			console.error("voice chats save failed:", error);
		}
	}
}
// Submits a schedule's prompt into its chat. Busy chats queue it as a followUp (PLAN SE1). Returns the recorded outcome.
async function submitSchedulePrompt(rec: ScheduleRecord, requestId: string): Promise<string> {
	try {
		const conv = await harness.conversation(rec.chatId as unknown as ConversationId, context);
		if (!conv) return "error: Chat not found.";
		watchTurnLimit(conv, await conv.submit({ type: "input", content: rec.content, whenBusy: "followUp", requestId }, context));
		explicitStops.clear(rec.chatId);
		return "submitted";
	} catch (error) {
		return `error: ${publicError(error)}`;
	}
}
let scheduleTickRunning = false;
// One tick: every due schedule fires once (latest-only catch-up inside dueFires), then its next run is persisted.
async function tickSchedules(): Promise<void> {
	if (scheduleTickRunning) return;
	scheduleTickRunning = true;
	try {
		const now = Date.now();
		const fires = dueFires(schedules, now);
		if (fires.length === 0) return;
		for (const f of fires) {
			const outcome = await submitSchedulePrompt(f.schedule, fireRequestId(f.schedule.id, f.occurrence));
			const rec = schedules.find((r) => r.id === f.schedule.id);
			if (rec) {
				rec.nextRunAt = f.nextRunAt;
				rec.lastRunAt = now;
				rec.lastOutcome = outcome;
			}
		}
		saveSchedules(config.dataDir, schedules);
		broadcastSchedules();
	} finally {
		scheduleTickRunning = false;
	}
}
// Shared view payload for the streaming watch callback and the initial openChat payload (Arch C C2).
function buildViewPayload(conv: Conversation, value: ConversationWatch["value"], eff: ChatSettings, statsFor: (view: { docs?: Record<string, unknown>; entries?: readonly StatsEntry[] }) => ReturnType<typeof chatStats>) {
	return { type: "view", view: value, conversationId: conv.id, notice: failureNotice(value.docs, latestTurnLimitCheck(value.entries)), working: workingLabel(value.docs), workingDetail: workingToolDetail(value.docs, value.entries), review: reviews.get(conv.id), keepGoing: keepGoing.get(conv.id), billionContext: billionContext.isOn(conv.id), delegates: delegates.isOn(conv.id), internet: internetState(conv.id), thinking: { level: thinking.get(conv.id), global: eff.thinkingLevel ?? "off" }, model: modelPayloadFor(conv.id, eff), questions: pendingQuestions(value.docs), queued: queuedMessages(value.docs, explicitStops.isStopped(conv.id)), pushes: pendingPushes(value.docs), subagents: runningSubagents(value.docs), delegateCounts: delegateCounts(), stats: statsFor(value) };
}
wss.on("connection", async (socket: WebSocket, req: import("node:http").IncomingMessage) => {
	let active: Conversation = root;
	let joined: string | undefined;
	const send = (payload: unknown) => {
		if (socket.readyState !== socket.OPEN) return;
		const stringifyStartedAt = performance.now();
		const text = JSON.stringify(payload);
		const stringifyMs = performance.now() - stringifyStartedAt;
		if (payload !== null && typeof payload === "object" && (payload as { type?: unknown }).type === "view") {
			viewMetrics.recordSent(String((payload as { conversationId?: unknown }).conversationId), Buffer.byteLength(text), stringifyMs);
		}
		socket.send(text);
	};
	// Current docs of the chat open on this socket, from its shared watch entry (Arch C3b):
	// the last delivered value, or the watch's live value before the first callback. No entry
	// (not joined yet, or a watch still starting with no value) reads as undefined, exactly as
	// the old per-socket watch value's docs did.
	const currentDocs = (): Record<string, unknown> | undefined => {
		const entry = joined === undefined ? undefined : sharedChatWatches.get(joined);
		if (entry === undefined) return undefined;
		try {
			return entry.getValue().docs;
		} catch {
			return undefined;
		}
	};
	const openChat = async (conv: Conversation) => {
		const previousJoined = joined;
		// Release this socket's subscription to the previous chat first (Arch C3b), even when
		// re-opening the same chat: the registry stops the shared watch only when its last
		// subscriber leaves, and acquiring below must not double-subscribe this socket. A
		// callback from a watch this socket has since left (fast open/new/fork) is dropped by
		// the registry's generation guard, as the old per-socket stale check did (BUG-10).
		if (previousJoined !== undefined) await sharedChatWatches.release(previousJoined, socket);
		if (socket.readyState !== socket.OPEN) return;
		active = conv;
		leaveChat(previousJoined, socket);
		joined = String(conv.id);
		watchConversations.set(joined, conv);
		let members = chatSockets.get(joined);
		if (members === undefined) chatSockets.set(joined, (members = new Set()));
		members.add(socket);
		let entry: Awaited<ReturnType<typeof sharedChatWatches.acquire>>;
		try {
			entry = await sharedChatWatches.acquire(joined, socket);
		} catch (error) {
			// Start failed: this socket never joined, so leave the chat instead of staying
			// in chatSockets and receiving fan-outs for a chat it has no initial view of.
			// The registry has already dropped the failed entry and this subscriber.
			leaveChat(joined, socket);
			joined = undefined;
			throw error;
		}
		if (socket.readyState !== socket.OPEN) {
			leaveChat(joined, socket);
			await sharedChatWatches.release(joined, socket);
			return;
		}
		// Build this socket's initial view fresh from the shared entry's current value (never
		// a replay of the last fan-out text), through the per-socket send closure above.
		const value = entry.getValue();
		const eff = settingsFor(conv.id);
		const buildStartedAt = performance.now();
		const payload = buildViewPayload(conv, value, eff, statsForConversation(conv));
		viewMetrics.recordBuild(String(conv.id), performance.now() - buildStartedAt, value.entries.length);
		send(payload);
		void drainStrandedQueued(conv, value.docs);
		// modelInstructions is what the resolved agent sends to the model (rules, then the chat's text).
		const agent = await conv.agent(context);
		send({ type: "open", conversationId: conv.id, title: titles[String(conv.id)] ?? (conv.id === root.id ? "Main chat" : "Chat"), instructions: chatInstructions[String(conv.id)] ?? "", modelInstructions: agent.instructions ?? "", folder: folderOf(conv.id), folderNotice: pendingFolderNotice ?? null, pushAllow: pushAllowState(conv.id), subagent: subagentParents[String(conv.id)] ?? null });
		// The start-up folder-migration notice goes out once, with the first open reply.
		pendingFolderNotice = undefined;
	};
	try {
		await openChat(root);
		send(settingsPayload());
		send(await chatList());
		send(schedulesPayload());
	} catch (error) {
		send({ type: "error", message: publicError(error) });
	}

	// Re-entering the app token opens a 5 minute window for secret changes. It is per socket, so a new login starts closed.
	let reauthAt: number | undefined;
	// Refusal for a change that needs the app token again. reauth:true tells the browser to show the unlock prompt.
	const reauthRefusal = (what: string) => ({ type: "error", reauth: true, message: `Enter the app token again to ${what}.` });
	// folders: every known chat folder, and any folder that still holds a grant, so it can be revoked.
	const secretsReply = () => {
		const grants = loadGrants(config.dataDir);
		const folders = [...new Set([...knownFolders(), ...Object.keys(grants).filter((k) => k !== "")])];
		return { type: "secrets", available: true, names: secretStore.list().filter((s) => !(PROVIDER_SECRET_NAMES as readonly string[]).includes(s.name)), reauthed: isReauthed(reauthAt, Date.now()), reauthLeftMs: isReauthed(reauthAt, Date.now()) ? REAUTH_WINDOW_MS - (Date.now() - (reauthAt ?? 0)) : 0, folders, grants };
	};

	const handleMessage = async (raw: unknown) => {
		let msg: ClientMessage;
		try {
			msg = JSON.parse(String(raw)) as ClientMessage;
		} catch {
			return send({ type: "error", message: "bad json" });
		}
		try {
			if (msg.type === "submit" && typeof msg.content === "string" && msg.content.trim()) {
				// steer: joins the running answer after the current tool step. followUp (default): waits for the answer to finish.
				const whenBusy = msg.whenBusy === "steer" ? "steer" : "followUp";
				// The folder's AGENTS.md is read again first, so an edit reaches this answer. A read error keeps the last rules.
				const folder = folderOf(active.id);
				if (folder) {
					const refreshed = await folderRules.refresh(folder);
					if (refreshed.error) send({ type: "error", message: refreshed.error });
					if (refreshed.changed) await applyChat(active, active.id);
				}
				watchTurnLimit(active, await active.submit({ type: "input", content: msg.content, whenBusy }, context));
				explicitStops.clear(active.id);
				stampActivity(active.id);
				const key = String(active.id);
				if (!titles[key] || titles[key] === "Chat") {
					titles[key] = titleFrom(msg.content);
					saveTitles(config.dataDir, titles, backend);
				}
				send(await chatList());
			} else if (msg.type === "queued-delete") {
				// Withdraw one queued steer/follow-up so it never joins the run. Only an id still queued in the
				// chat open on this socket can be deleted (the answer/push pattern), and the withdrawal is scoped
				// to that chat, so a stale or foreign id can never withdraw another chat's message. An id that
				// landed between the card rendering and the click is a quiet no-op: the next view shows the
				// message in the transcript instead. Removal is server-side only; the watch view drops the card.
				if (typeof msg.id !== "number" || !Number.isInteger(msg.id) || msg.id <= 0) return send({ type: "error", message: "That queued message cannot be deleted." });
				const open = queuedMessages(currentDocs());
				if (!open.some((q) => q.id === msg.id)) return;
				await harness.abortSubmission(msg.id as unknown as SubmissionId, context, active.id);
			} else if (msg.type === "queued-steer-now") {
				// Steer one queued message now (Card 3C, D1: no native promote, so withdraw + resubmit). Only an id
				// still queued in the chat open on this socket can be steered now, and the withdrawal is scoped to
				// that chat, so a stale or foreign id can never touch another chat's message. An id that already
				// landed between the card rendering and the click is a quiet no-op, exactly like queued-delete.
				// The resubmitted payload is the full server-side queued text looked up by id below — never the
				// client card preview, which is truncated to 280 chars and would lose the tail of the message.
				// Abort-first ordering: the original submission is withdrawn first and the text is resubmitted
				// only when that withdrawal reports "aborted"; "settled"/"not_found" means it already landed (or
				// never existed here), and resubmitting then would deliver it twice. If the resubmit itself
				// throws after a successful abort, the full server-side text is sent back in the error's
				// restoreText so the browser restores it in the composer (Card 2D, bug 12) rather than
				// losing it. Unlike the submit handler above, there is deliberately
				// no folder-rules refresh or title side effect here: the payload is an existing queued user
				// message already admitted to this chat, not new user text typed at the composer.
				if (typeof msg.id !== "number" || !Number.isInteger(msg.id) || msg.id <= 0) return send({ type: "error", message: "That queued message cannot be steered now." });
				const text = queuedSteerNowText(queuedMessages(currentDocs()), msg.id);
				if (text === null) return;
				const result = await harness.abortSubmission(msg.id as unknown as SubmissionId, context, active.id);
				if (result !== "aborted") return;
				try {
					watchTurnLimit(active, await active.submit({ type: "input", content: text, whenBusy: "steer" }, context));
					explicitStops.clear(active.id);
				} catch {
					return send({ type: "error", message: "Steer now could not be sent — your message has been restored in the composer below.", restoreText: text });
				}
			} else if (msg.type === "queued-deliver-now") {
				// Deliver a delegate report held behind an explicit Stop (bug E). Chat-scoped like
				// queued-delete: only the chat open on this socket, and only a still-held delegate
				// report re-checked server-side — a stale click (already cleared/delivered, or nothing
				// held) is a quiet no-op. The marker is cleared BEFORE the submit; a busy-reject race
				// is harmless (the next user submit clears anyway, and repeat clicks fail the re-check).
				// Whole-inbox delivery via a continue, exactly like the stranded drain.
				if (!(explicitStops.isStopped(active.id) && queuedMessages(currentDocs()).some((q) => q.delegateReport))) return;
				explicitStops.clear(active.id);
				try {
					watchTurnLimit(active, await active.submit({ type: "continue" }, context));
				} catch {
					// Busy-reject race: a run already started; it will place the held items itself.
				}
			} else if (msg.type === "abort") {
				explicitStops.set(active.id);
				await active.abort(context);
			} else if (msg.type === "fork") {
				// Branch: a new chat with the history up to and including entryId, then switch to it.
				const fork = await active.fork(msg.entryId as unknown as EntryId, { ownership: { kind: "ownerless" } }, context);
				conversationIndex.add({ id: fork.id, parentId: active.id, taskOwned: false });
				stampActivity(fork.id);
				titles[String(fork.id)] = `Branch of ${titles[String(active.id)] ?? "Main chat"}`.slice(0, 80);
				saveTitles(config.dataDir, titles, backend);
				if (chatInstructions[String(active.id)] !== undefined) {
					chatInstructions[String(fork.id)] = chatInstructions[String(active.id)];
					saveChatInstructions(config.dataDir, chatInstructions, backend);
				}
				const parentChatModel = chatModels.get(active.id);
				if (parentChatModel) chatModels.update(fork.id, parentChatModel);
				// The fork shares its parent chat's folder (a folderless parent's deterministic chat-<id>
				// folder included): no folder copy, the same files are already there.
				chatFolders[String(fork.id)] = folderOf(active.id);
				saveChatFolders(config.dataDir, chatFolders, backend);
				await applyChat(fork, fork.id);
				await openChat(fork);
				send(await chatList());
			} else if (msg.type === "new") {
				// Optional folder under /workspace: created on the runner first, so a failure leaves no chat behind.
				const folder = typeof msg.folder === "string" ? msg.folder.trim() : "";
				if (folder) {
					const problem = checkFolderName(folder);
					if (problem) return send({ type: "error", message: problem });
					if (!(await makeFolder(folder))) return send({ type: "error", message: "Could not create that folder on the runner." });
				}
				// A folder's AGENTS.md is read before the chat exists, so a refusal leaves no chat behind.
				// A folder with no AGENTS.md gets one that names the workspace location (an existing file is left alone).
				if (folder) {
					// Old workspace text (legacy) moves into AGENTS.md inside refresh, so the autofill only runs without it.
					if (folderRules.legacyText(folder) === undefined && !(await ensureAgentsFile(folder))) return send({ type: "error", message: "Could not create AGENTS.md in that folder on the runner." });
					const problem = await refreshFolder(folder);
					if (problem) return send({ type: "error", message: problem });
				}
				// A new folder starts with no MCP servers on. Existing folders keep their settings.
				if (folder && !Object.values(chatFolders).includes(folder) && !workspaceConfigs[folder]) {
					workspaceConfigs[folder] = { enabledMcp: [] };
					saveWorkspaceConfigs(config.dataDir, workspaceConfigs);
				}
				const conv = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
				conversationIndex.add({ id: conv.id, parentId: null, taskOwned: false });
				stampActivity(conv.id);
				titles[String(conv.id)] = "Chat";
				saveTitles(config.dataDir, titles, backend);
				if (folder) {
					chatFolders[String(conv.id)] = folder;
					saveChatFolders(config.dataDir, chatFolders, backend);
				} else {
					// Blank folder: the chat gets its own deterministic chat-<id> folder (no workspace
					// config entry for it). Creation is best effort, as it was for folderless chats before: log and continue.
					const f = defaultFolderFor(conv.id);
					chatFolders[String(conv.id)] = f;
					saveChatFolders(config.dataDir, chatFolders, backend);
					if (!(await makeFolder(f))) console.error(`runner: could not create folder ${f} for chat ${String(conv.id)}`);
					if (!(await ensureAgentsFile(f))) console.error(`runner: could not create AGENTS.md in folder ${f} for chat ${String(conv.id)}`);
				}
				await applyChat(conv, conv.id);
				await openChat(conv);
				send(await chatList());
			} else if (msg.type === "open") {
				const conv = await harness.conversation(msg.conversationId as unknown as ConversationId, context);
				if (!conv) return send({ type: "error", message: "Chat not found." });
				await openChat(conv);
				send(await chatList());
			} else if (msg.type === "delete") {
				// Hides a chat from the sidebar. History stays in storage. The socket moves to another visible chat,
				// or a new one is created when none is left.
				const id = String(msg.conversationId);
				if (!/^\d+$/.test(id)) return send({ type: "error", message: "Chat not found." });
				if (id === String(root.id)) return send({ type: "error", message: "The main chat cannot be deleted." });
				hiddenChats.add(id);
				saveHiddenChats(config.dataDir, hiddenChats, backend);
				// The deleted chat's schedules go with it (BUG-07); the tick must not submit into a hidden chat.
				removeSchedulesFor(new Set([id]));
				pruneChatMapsFor(new Set([String(id)]));
				if (String(active.id) === id) {
					// Index query with the old scan predicate preserved exactly: every indexed chat
					// (task-owned children included) except hidden ones, numeric ascending. The
					// just-deleted chat is already hidden and tombstoned out of the index above.
					const visible = conversationIndex.all().map((r) => String(r.id)).filter((x) => !hiddenChats.has(x));
					const next = nextVisibleChat(visible, id);
					const target = next === undefined ? undefined : await harness.conversation(next as unknown as ConversationId, context);
					if (target) {
						// The chosen fallback came from the index itself; re-add its own record
						// (idempotent) rather than guessed defaults, which could clobber its
						// fork parent or task-owned flag.
						const chosen = next === undefined ? undefined : conversationIndex.get(Number(next));
						if (chosen) conversationIndex.add(chosen);
						await openChat(target);
					} else {
						const conv = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
						conversationIndex.add({ id: conv.id, parentId: null, taskOwned: false });
						titles[String(conv.id)] = "Chat";
						saveTitles(config.dataDir, titles, backend);
						await applyChat(conv, conv.id);
						await openChat(conv);
					}
				}
				send(await chatList());
			} else if (msg.type === "list") {
				send(await chatList());
			} else if (msg.type === "schedules") {
				send(schedulesPayload());
			} else if (msg.type === "schedule-add") {
				const content = typeof msg.content === "string" ? msg.content.trim() : "";
				if (!content) return send({ type: "error", message: "Schedule prompt must not be empty." });
				const problem = msg.timing ? checkTiming(msg.timing) : "Schedule timing is missing.";
				if (problem) return send({ type: "error", message: problem });
				const chatId = msg.chatId !== undefined ? String(msg.chatId) : String(active.id);
				const conv = await harness.conversation(chatId as unknown as ConversationId, context);
				if (!conv) return send({ type: "error", message: "Chat not found." });
				const now = Date.now();
				const rec = makeSchedule({ id: newScheduleId(now), title: typeof msg.title === "string" && msg.title.trim() ? msg.title.trim().slice(0, 80) : titleFrom(content), chatId, content, timing: msg.timing }, now);
				schedules.push(rec);
				saveSchedules(config.dataDir, schedules);
				broadcastSchedules();
			} else if (msg.type === "schedule-delete") {
				schedules = schedules.filter((r) => r.id !== msg.id);
				saveSchedules(config.dataDir, schedules);
				broadcastSchedules();
			} else if (msg.type === "schedule-toggle") {
				const rec = schedules.find((r) => r.id === msg.id);
				if (!rec) return send({ type: "error", message: "Schedule not found." });
				rec.paused = !rec.paused;
				// Resuming skips stale occurrences: the next run is the first one after now.
				if (!rec.paused) rec.nextRunAt = nextRunAfter(rec.timing, rec.createdAt, Date.now());
				saveSchedules(config.dataDir, schedules);
				broadcastSchedules();
			} else if (msg.type === "schedule-run") {
				const rec = schedules.find((r) => r.id === msg.id);
				if (!rec) return send({ type: "error", message: "Schedule not found." });
				rec.lastOutcome = await submitSchedulePrompt(rec, `sched-${rec.id}-run-${Date.now()}`);
				rec.lastRunAt = Date.now();
				saveSchedules(config.dataDir, schedules);
				broadcastSchedules();
			} else if (msg.type === "settings") {
				// A missing provider keeps the historical anthropic default (only the review handler falls
				// back to the saved reviewer provider, BUG-13); an unrecognised one is refused.
				const provider = providerOfMsg(msg.provider) ?? "anthropic";
				if (provider === "__invalid__") return send({ type: "error", message: "Unknown provider." });
				const info = modelInfo(models, String(msg.modelId), provider);
				if (!info) return send({ type: "error", message: "Unknown model." });
				if (typeof msg.contextLimit !== "number" || typeof msg.maxTurns !== "number") return send({ type: "error", message: "Settings must be numbers." });
				const next: ChatSettings = { provider, modelId: info.id, thinkingLevel: isThinkingLevel(msg.thinkingLevel) ? msg.thinkingLevel : "off", contextLimit: msg.contextLimit, maxTurns: msg.maxTurns, ...(msg.maxSubagents !== undefined ? { maxSubagents: msg.maxSubagents } : settings.maxSubagents !== undefined ? { maxSubagents: settings.maxSubagents } : {}) };
				const problem = checkSettings(next, info);
				if (problem) return send({ type: "error", message: problem });
				await applyToAll(next);
				saveSettings(config.dataDir, next);
				settings = next;
				send(settingsPayload());
			} else if (msg.type === "git-remote") {
				// The push target. Saved with the other settings; changing it needs no re-entry of the app token (it is not a secret).
				if (!isReauthed(reauthAt, Date.now())) return send(reauthRefusal("change the git remote"));
				const checked = checkRemoteUrl(msg.url);
				if (!checked.ok) return send({ type: "error", message: checked.error });
				saveGitRemote(config.dataDir, checked.url);
				send(settingsPayload());
			} else if (msg.type === "chat-instructions") {
				// Extra instructions for this chat only. Applied from its next request.
				const problem = checkChatInstructions(msg.text);
				if (problem) return send({ type: "error", message: problem });
				const text = (msg.text as string).trim();
				const key = String(active.id);
				if (text) chatInstructions[key] = text;
				else delete chatInstructions[key];
				saveChatInstructions(config.dataDir, chatInstructions, backend);
				await applyChat(active, active.id);
				send({ type: "chat-instructions", conversationId: active.id, instructions: text });
			} else if (msg.type === "workspace-agents-get") {
				const folder = typeof msg.folder === "string" ? msg.folder : "";
				if (!chatUsesFolder(folder)) return send({ type: "error", message: "No chat uses that folder." });
				const read = await readAgents(folder);
				if ("error" in read) return send({ type: "error", message: read.error });
				// Without AGENTS.md, a folder that still has old workspace text shows that text (it moves over on save).
				send({ type: "workspace-agents", folder, found: read.found, text: read.found ? read.text : (folderRules.legacyText(folder) ?? "") });
			} else if (msg.type === "workspace-agents-save") {
				// Writes the folder's AGENTS.md on the runner. Every chat in the folder gets the new rules now.
				const folder = typeof msg.folder === "string" ? msg.folder : "";
				if (!chatUsesFolder(folder)) return send({ type: "error", message: "No chat uses that folder." });
				const text = typeof msg.text === "string" ? msg.text : undefined;
				if (text === undefined) return send({ type: "error", message: "AGENTS.md must be text." });
				if (!(await writeAgents(folder, text))) return send({ type: "error", message: "The runner refused to write AGENTS.md." });
				folderRules.set(folder, text);
				folderRules.forgetLegacy(folder);
				await applyFolder(folder);
				send({ type: "workspace-agents", folder, found: true, text });
			} else if (msg.type === "api-keys-get") {
				send({ type: "api-keys", keys: publicApiKeys(loadApiKeys(config.dataDir)) });
			} else if (msg.type === "api-key-create") {
				if (!isReauthed(reauthAt, Date.now())) return send(reauthRefusal("create a Home Assistant voice key"));
				const problem = checkLabel(msg.label);
				if (problem) return send({ type: "api-key-error", message: problem });
				const created = createApiKey(config.dataDir, msg.label);
				send({ type: "api-key-created", key: created.key, record: { id: created.record.id, label: created.record.label, createdAt: created.record.createdAt } });
				send({ type: "api-keys", keys: publicApiKeys(loadApiKeys(config.dataDir)) });
			} else if (msg.type === "api-key-revoke") {
				if (!isReauthed(reauthAt, Date.now())) return send(reauthRefusal("revoke a Home Assistant voice key"));
				if (!revokeApiKey(config.dataDir, String(msg.id))) return send({ type: "api-key-error", message: "No key with that id." });
				send({ type: "api-keys", keys: publicApiKeys(loadApiKeys(config.dataDir)) });
			} else if (msg.type === "workspace-get") {
				// Read-only: config, effective values and MCP servers for the dialog. Rules are read with workspace-agents-get.
				const folder = typeof msg.folder === "string" ? msg.folder : "";
				if (!chatUsesFolder(folder)) return send({ type: "error", message: "No chat uses that folder." });
				send(await workspaceReply(folder));
			} else if (msg.type === "folder-order") {
				// Drag reorder: save the whole visible folder order (only folders a chat actually uses,
				// no-folder excluded). Unfiled chat-<id> folders count here (chatList carries them)
				// even though knownFolders()/chatUsesFolder excludes them as dialog targets.
				const used = new Set(chatRows().map((c) => c.folder).filter((f) => typeof f === "string" && f !== ""));
				folderPins = (Array.isArray(msg.folders) ? msg.folders : []).filter((f): f is string => typeof f === "string" && used.has(f));
				saveFolderPins(config.dataDir, folderPins);
				send(await chatList());
			} else if (msg.type === "folder-pin" || msg.type === "folder-move") {
				// Sidebar pins. The folder must be one a chat uses; that includes Unfiled chat-<id>
				// folders (pinned by their real name, labelled "Unfiled" in the sidebar), which
				// chatUsesFolder/knownFolders deliberately excludes as workspace-dialog targets.
				const folder = typeof msg.folder === "string" ? msg.folder : "";
				const used = new Set(chatRows().map((c) => c.folder));
				if (!folder || !used.has(folder)) return send({ type: "error", message: "No chat uses that folder." });
				if (msg.type === "folder-pin") folderPins = pinnedSet(folderPins, folder, msg.pinned === true);
				else if (folderPins.includes(folder)) folderPins = pinnedMove(folderPins, folder, msg.dir === -1 ? -1 : 1);
				saveFolderPins(config.dataDir, folderPins);
				send(await chatList());
			} else if (msg.type === "workspace-config") {
				const folder = typeof msg.folder === "string" ? msg.folder : "";
				if (!chatUsesFolder(folder)) return send({ type: "error", message: "No chat uses that folder." });
				const checked = checkWorkspaceConfig(msg.config, settings, (m, prov) => modelInfo(models, m, prov));
				if ("error" in checked) return send({ type: "error", message: checked.error });
				// Changing "Pushes without asking" needs the app token window, like the per-chat toggle: a locked save
				// that changes it is refused whole (nothing saved) and the dialog is resent so the box reverts. An
				// absent field (older clients, partial saves) reads as off and is not gated: turning off is safe.
				const pushNow = checked.config.pushWithoutAsking === true;
				const pushChanged = "pushWithoutAsking" in checked.config && pushNow !== (workspaceConfigs[folder]?.pushWithoutAsking === true);
				if (pushChanged && !isReauthed(reauthAt, Date.now())) {
					auditSecret(config.dataDir, { action: pushNow ? "grant" : "revoke", name: "push", outcome: "refused", detail: `allow always: not re-authenticated (folder ${folder})` });
					send(await workspaceReply(folder));
					return send(reauthRefusal("change folder push permissions"));
				}
				if (Object.keys(checked.config).length > 0) workspaceConfigs[folder] = checked.config;
				else delete workspaceConfigs[folder];
				saveWorkspaceConfigs(config.dataDir, workspaceConfigs);
				if (pushChanged) {
					auditSecret(config.dataDir, { action: pushNow ? "grant" : "revoke", name: "push", outcome: "ok", detail: `allow always ${pushNow ? "on" : "off"} for folder ${folder} (folder settings)` });
					broadcastPushAllow(folder, pushNow);
				}
				await applyFolder(folder);
				send(await workspaceReply(folder));
			} else if (msg.type === "folder-delete") {
				// Deletes a workspace folder: files on the runner first, then chats hidden and settings dropped (src/folder-delete.ts).
				const folder = typeof msg.folder === "string" ? msg.folder : "";
				const problem = checkFolderName(folder);
				if (problem) return send({ type: "error", message: problem });
				if (!chatUsesFolder(folder)) return send({ type: "error", message: "No chat uses that folder." });
				if (!isReauthed(reauthAt, Date.now())) {
					auditSecret(config.dataDir, { action: "remove", name: `folder:${folder}`, outcome: "refused", detail: "not re-authenticated" });
					return send(reauthRefusal("delete a folder"));
				}
				if (!(await deleteFolderOnRunner(folder))) return send({ type: "error", message: "Could not delete that folder on the runner." });
				const plan = planFolderDelete({ folder, chatFolders, workspaceConfigs, folderPins, grants: loadGrants(config.dataDir), voiceChats });
				for (const id of plan.chatIds) { hiddenChats.add(id); }
				saveHiddenChats(config.dataDir, hiddenChats, backend);
				delete workspaceConfigs[folder];
				saveWorkspaceConfigs(config.dataDir, workspaceConfigs);
				folderPins = plan.folderPins;
				saveFolderPins(config.dataDir, folderPins);
				if (loadGrants(config.dataDir)[folder] !== undefined) saveGrants(config.dataDir, plan.grants);
				delete voiceChats[folder];
				saveVoiceChats(config.dataDir, voiceChats, backend);
				removeSchedulesFor(new Set(plan.chatIds));
				pruneChatMapsFor(new Set(plan.chatIds.map((chatId) => String(chatId))));
				folderRules.set(folder, "");
				folderRules.forgetLegacy(folder);
				auditSecret(config.dataDir, { action: "remove", name: `folder:${folder}`, outcome: "ok", detail: `${plan.chatIds.length} chat(s) hidden` });
				if (plan.chatIds.includes(String(active.id))) {
					// Same index query/predicate as the chat-delete fallback above (task-owned
					// included, hidden excluded, ascending); folder chats are hidden+tombstoned already.
					const visible = conversationIndex.all().map((r) => String(r.id)).filter((x) => !hiddenChats.has(x));
					const next = nextVisibleChat(visible, String(active.id));
					const target = next === undefined ? undefined : await harness.conversation(next as unknown as ConversationId, context);
					if (target) {
						const chosen = next === undefined ? undefined : conversationIndex.get(Number(next));
						if (chosen) conversationIndex.add(chosen);
						await openChat(target);
					} else {
						const conv = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
						conversationIndex.add({ id: conv.id, parentId: null, taskOwned: false });
						titles[String(conv.id)] = "Chat";
						saveTitles(config.dataDir, titles, backend);
						await applyChat(conv, conv.id);
						await openChat(conv);
					}
				}
				send({ type: "folder-deleted", folder });
				send(await chatList());
			} else if (msg.type === "folder-rename") {
				// Renames a workspace folder: the directory moves on the runner first, then every saved setting
				// follows to the new name (src/folder-rename.ts). Chats keep ids, history and grants. No re-auth:
				// unlike delete this is reversible by renaming back.
				const folder = typeof msg.folder === "string" ? msg.folder : "";
				const newFolder = typeof msg.newFolder === "string" ? msg.newFolder.trim() : "";
				const problem = checkFolderName(folder) ?? checkFolderName(newFolder);
				if (problem) return send({ type: "error", message: problem });
				if (!chatUsesFolder(folder)) return send({ type: "error", message: "No chat uses that folder." });
				if (newFolder === folder) return send({ type: "error", message: "The new name is the same as the current name." });
				if (Object.values(chatFolders).includes(newFolder)) return send({ type: "error", message: "Another chat already uses that folder name." });
				if (!(await renameFolderOnRunner(folder, newFolder))) return send({ type: "error", message: "Could not rename that folder on the runner. The new name may already exist there." });
				const plan = planFolderRename({ folder, newFolder, chatFolders, workspaceConfigs, folderPins, grants: loadGrants(config.dataDir), voiceChats });
				for (const id of plan.chatIds) chatFolders[id] = newFolder;
				saveChatFolders(config.dataDir, chatFolders, backend);
				delete workspaceConfigs[folder];
				if (plan.workspaceConfigs[newFolder] !== undefined) workspaceConfigs[newFolder] = plan.workspaceConfigs[newFolder];
				saveWorkspaceConfigs(config.dataDir, workspaceConfigs);
				folderPins = plan.folderPins;
				saveFolderPins(config.dataDir, folderPins);
				if (loadGrants(config.dataDir)[folder] !== undefined) saveGrants(config.dataDir, plan.grants);
				voiceChats = plan.voiceChats;
				saveVoiceChats(config.dataDir, voiceChats, backend);
				folderRules.renameFolder(folder, newFolder);
				await applyFolder(newFolder);
				send({ type: "folder-renamed", folder, newFolder });
				send(await chatList());
			} else if (msg.type === "review") {
				// Answer review for this chat only. Takes effect on the next answer.
				const patch: { on?: boolean; reviewerModel?: string | null; reviewerProvider?: string | null } = {};
				if (msg.on !== undefined) patch.on = msg.on === true;
				if (msg.reviewerModel !== undefined) {
					const id = String(msg.reviewerModel);
					const rProvider = providerOfMsg(msg.reviewerProvider) ?? providerOf(settings);
					if (rProvider === "__invalid__") return send({ type: "error", message: "Unknown provider." });
					if (id !== "" && !modelInfo(models, id, rProvider)) return send({ type: "error", message: "Unknown reviewer model." });
					patch.reviewerModel = id === "" ? null : id;
					patch.reviewerProvider = id === "" ? null : rProvider;
				}
				send({ type: "review", conversationId: active.id, ...reviews.update(active.id, patch) });
			} else if (msg.type === "billioncontext") {
				// Per chat. Folding off gives the chat Pi Durable's compaction back (applySettings); takes effect on the next request.
				if (typeof msg.on !== "boolean") return send({ type: "error", message: "Billion-context switch needs on: true or false." });
				const on = billionContext.update(active.id, msg.on);
				await applyChat(active, active.id);
				send({ type: "billioncontext", conversationId: active.id, on });
			} else if (msg.type === "delegates") {
				// Per chat, on by default: a delegate call costs a full child run on top of the parent's (applyChat applies it).
				if (typeof msg.on !== "boolean") return send({ type: "error", message: "Delegates switch needs on: true or false." });
				const on = delegates.update(active.id, msg.on);
				await applyChat(active, active.id);
				send({ type: "delegates", conversationId: active.id, on });
			} else if (msg.type === "chatmodel") {
				// Per chat. Empty/missing/non-string modelId clears the override (inherit workspace/global);
				// an unknown provider/model is refused and nothing is saved. Takes effect on the next request.
				if (typeof msg.modelId !== "string" || msg.modelId === "") {
					chatModels.update(active.id, null);
				} else {
					const modelId = msg.modelId;
					const provider = providerOfMsg(msg.provider) ?? providerOf(settings);
					if (provider === "__invalid__" || !modelInfo(models, modelId, provider)) return send({ type: "error", message: "Unknown model." });
					chatModels.update(active.id, { provider, modelId });
				}
				await applyChat(active, active.id);
				send({ type: "chatmodel", conversationId: active.id, model: modelPayloadFor(active.id, settingsFor(active.id)) });
			} else if (msg.type === "thinking") {
				// Per chat. null/"" clears the override (inherit workspace/global); takes effect on the next request.
				const raw = msg.level;
				if (raw !== undefined && raw !== null && raw !== "" && !isThinkingLevel(raw)) return send({ type: "error", message: "Unknown thinking level." });
				const level = thinking.update(active.id, isThinkingLevel(raw) ? raw : null);
				await applyChat(active, active.id);
				send({ type: "thinking", conversationId: active.id, level, global: settingsFor(active.id).thinkingLevel ?? "off" });
						} else if (msg.type === "keepgoing") {
				// Per chat. Takes effect on the next answer (the instructions change with the switch).
				const patch: { on?: boolean; maxContinues?: number | null } = {};
				if (msg.on !== undefined) patch.on = msg.on === true;
				if (msg.maxContinues !== undefined) patch.maxContinues = msg.maxContinues === null ? null : clampMaxContinues(msg.maxContinues);
				const next = keepGoing.update(active.id, patch);
				await applyChat(active, active.id);
				send({ type: "keepgoing", conversationId: active.id, ...next });
			} else if (msg.type === "answer") {
				// Only a question that is open in the chat on this socket can be answered. The answer goes to the parked tool call.
				const open = pendingQuestions(currentDocs());
				const question = open.find((q) => q.taskId === msg.taskId && q.key === msg.key);
				if (!question) return send({ type: "answer-result", ok: false, taskId: msg.taskId, key: msg.key, error: "That question is no longer open." });
				const checked = checkAnswer(msg.text);
				if (!checked.ok) return send({ type: "answer-result", ok: false, taskId: msg.taskId, key: msg.key, error: checked.error });
				const result = await harness.signal(msg.taskId as unknown as TaskId, AnswerSignal, msg.key, { text: checked.text }, context);
				if (result === "delivered") send({ type: "answer-result", ok: true, taskId: msg.taskId, key: msg.key });
				else send({ type: "answer-result", ok: false, taskId: msg.taskId, key: msg.key, error: "The question was already answered or has closed." });
			} else if (msg.type === "delegate-cancel") {
				// Cancel a running subagent shown in the open chat: a foreground parked delegate is
				// signalled on its tool task; otherwise fall back to the background anchor by child id.
				if (!Number.isInteger(msg.conversationId) || msg.conversationId <= 0) return send({ type: "delegate-cancel-result", ok: false, conversationId: msg.conversationId });
				const row = runningSubagents(currentDocs()).find((s) => Number(s.conversationId) === msg.conversationId);
				if (row) {
					const result = await harness.signal(row.taskId as unknown as TaskId, DelegateCancelledSignal, foregroundCancelKey(row.taskId), { runId: foregroundCancelKey(row.taskId) }, context);
					return send({ type: "delegate-cancel-result", ok: result === "delivered" || result === "duplicate", conversationId: msg.conversationId });
				}
				const outcome = await requestDelegateCancel({ conversationId: active.id, commit: (change, ctx) => active.commit(change, ctx) }, context, { conversationId: msg.conversationId });
				send({ type: "delegate-cancel-result", ok: outcome.outcome === "cancelling", conversationId: msg.conversationId });
			} else if (msg.type === "push-decide") {
				// Only a push that is waiting for approval in this chat can be decided. The app pushes; the runner never does.
				const open = pendingPushes(currentDocs());
				const push = open.find((p) => p.taskId === msg.taskId && p.key === msg.key);
				if (!push) return send({ type: "push-result", ok: false, taskId: msg.taskId, key: msg.key, error: "That push is no longer waiting for approval." });
				// Allow always turns on this folder's setting (every chat in the folder inherits it). It is saved only with an approval, needs the app token window,
				// and is audited. A rejection never turns it on.
				// Allow always never covers main: pushes to main always get a card.
				const approve = msg.approve === true;
				const requested = msg.allowAlways === true;
				// Refusal check: would this decision grant (if delivered) and is the app token window open?
				if (grantAfterDecision(push, approve, requested, true) && !isReauthed(reauthAt, Date.now())) {
					auditSecret(config.dataDir, { action: "grant", name: "push", outcome: "refused", detail: "allow always: not re-authenticated" });
					return send({ type: "push-result", ok: false, taskId: msg.taskId, key: msg.key, error: "Enter the app token again to allow pushes always." });
				}
				const result = await harness.signal(msg.taskId as unknown as TaskId, PushDecisionSignal, msg.key, { approve }, context);
				// The grant is saved only after the decision is delivered, so a stale card cannot turn it on.
				const allowAlways = grantAfterDecision(push, approve, requested, result === "delivered");
				if (allowAlways) {
					const folder = effectiveFolderOf(active.id);
					setFolderPushAllow(folder, true);
					auditSecret(config.dataDir, { action: "grant", name: "push", outcome: "ok", detail: `allow always on for folder ${folder} (chat ${active.id}), branch ${push.branch}` });
					broadcastPushAllow(folder, true);
				}
				if (result === "delivered") send({ type: "push-result", ok: true, taskId: msg.taskId, key: msg.key, approve, allowAlways });
				else send({ type: "push-result", ok: false, taskId: msg.taskId, key: msg.key, error: "The push was already decided or has closed." });
			} else if (msg.type === "push-allow-set") {
				// The folder's Allow always setting for the open chat's folder (every chat in the folder inherits it),
				// changed from the chat. Needs the app token window, like secret changes.
				const on = msg.on === true;
				const folder = effectiveFolderOf(active.id);
				if (!isReauthed(reauthAt, Date.now())) {
					auditSecret(config.dataDir, { action: on ? "grant" : "revoke", name: "push", outcome: "refused", detail: `allow always: not re-authenticated (folder ${folder})` });
					// Resend the real state so the checkbox goes back to what is saved.
					broadcastToChat(String(active.id), { type: "push-allow", conversationId: String(active.id), on: pushAllowState(active.id) });
					return send(reauthRefusal("change push permissions"));
				}
				setFolderPushAllow(folder, on);
				// A legacy per-chat entry for this chat (not yet migrated) would keep it on; drop it so off really is off.
				if (!on && isAllowed(loadAllowances(config.dataDir), String(active.id))) saveAllowances(config.dataDir, withAllowance(loadAllowances(config.dataDir), String(active.id), false));
				auditSecret(config.dataDir, { action: on ? "grant" : "revoke", name: "push", outcome: "ok", detail: `allow always ${on ? "on" : "off"} for folder ${folder} (chat ${active.id})` });
				broadcastPushAllow(folder, on);
			} else if (msg.type === "build-status") {
				send({ type: "build", id: BUILD_ID });
			} else if (msg.type === "auth-status") {
				send(await authPayload());
			} else if (msg.type === "auth-set") {
				const provider = providerOfMsg(msg.provider) ?? "anthropic";
				if (provider === "__invalid__") return send({ type: "error", message: "Unknown provider." });
				const secretName = PROVIDER_SECRET_BY_ID[provider]!;
				if (!isReauthed(reauthAt, Date.now())) {
					auditSecret(config.dataDir, { action: "set", name: secretName, outcome: "refused", detail: "not re-authenticated" });
					return send(reauthRefusal(`change the ${provider} key`));
				}
				const key = typeof msg.key === "string" ? msg.key.trim() : "";
				const problem = checkProviderKeyFormat(provider, key);
				if (problem) return send({ type: "error", message: problem });
				// D4: a browser-entered key is only stored encrypted (the mandatory secret store).
				await setProviderKey(models, provider, key);
				auditSecret(config.dataDir, { action: "set", name: secretName, outcome: "ok" });
				send(await authPayload());
			} else if (msg.type === "auth-clear") {
				const provider = providerOfMsg(msg.provider) ?? "anthropic";
				if (provider === "__invalid__") return send({ type: "error", message: "Unknown provider." });
				const secretName = PROVIDER_SECRET_BY_ID[provider]!;
				if (!isReauthed(reauthAt, Date.now())) {
					auditSecret(config.dataDir, { action: "remove", name: secretName, outcome: "refused", detail: "not re-authenticated" });
					return send(reauthRefusal(`remove the ${provider} key`));
				}
				await clearProviderKey(models, provider);
				auditSecret(config.dataDir, { action: "remove", name: secretName, outcome: "ok" });
				send(await authPayload());
			} else if (msg.type === "secrets-list") {
				send(secretsReply());
			} else if (msg.type === "secrets-reauth") {
				// Same per-address limit as the login form, so the app token cannot be guessed over the socket.
				const wait = reauthLimiter.begin(clientKey(req));
				if (wait > 0) return send({ type: "error", message: `Too many tries. Wait ${wait} seconds and try again.` });
				const given = typeof msg.token === "string" ? msg.token.trim() : "";
				if (!tokenMatches(given, accessToken)) {
					auditSecret(config.dataDir, { action: "reauth", outcome: "refused" });
					return send({ type: "error", message: "That is not the app token." });
				}
				reauthAt = Date.now();
				reauthLimiter.succeeded(clientKey(req));
				auditSecret(config.dataDir, { action: "reauth", outcome: "ok" });
				send(secretsReply());
			} else if (msg.type === "secrets-set" || msg.type === "secrets-remove") {
				const name = typeof msg.name === "string" ? msg.name : "";
				if ((PROVIDER_SECRET_NAMES as readonly string[]).includes(name)) return send({ type: "error", message: "A provider key is changed in its provider key section, not here." });
				if (!isReauthed(reauthAt, Date.now())) {
					auditSecret(config.dataDir, { action: msg.type === "secrets-set" ? "set" : "remove", name, outcome: "refused", detail: "not re-authenticated" });
					return send({ type: "error", message: "Enter the app token again to change secrets." });
				}
				try {
					if (msg.type === "secrets-set") secretStore.set(name, typeof msg.value === "string" ? msg.value : "");
					else if (!secretStore.remove(name)) return send({ type: "error", message: "No secret with that name." });
					auditSecret(config.dataDir, { action: msg.type === "secrets-set" ? "set" : "remove", name, outcome: "ok" });
				} catch (error) {
					auditSecret(config.dataDir, { action: msg.type === "secrets-set" ? "set" : "remove", name, outcome: "refused", detail: error instanceof Error ? error.message : "error" });
					return send({ type: "error", message: error instanceof Error ? error.message : "Could not save the secret." });
				}
				send(secretsReply());
			} else if (msg.type === "secret-grant") {
				// Per-folder access to a secret. Needs the same re-authentication as changing secrets; GitHub token only for now.
				const name = typeof msg.name === "string" ? msg.name : "";
				const folder = typeof msg.folder === "string" ? msg.folder : "";
				const on = msg.on === true;
				if (name !== GITHUB_TOKEN_SECRET) return send({ type: "error", message: `Only ${GITHUB_TOKEN_SECRET} can be granted to a folder.` });
				if (on && !secretStore.list().some((x) => x.name === name)) return send({ type: "error", message: `Save ${name} in Secrets before granting it to a folder.` });
				if (!isReauthed(reauthAt, Date.now())) {
					auditSecret(config.dataDir, { action: on ? "grant" : "revoke", name, outcome: "refused", detail: "not re-authenticated" });
					return send({ type: "error", message: "Enter the app token again to change secrets." });
				}
				if (folder === "") {
					auditSecret(config.dataDir, { action: on ? "grant" : "revoke", name, outcome: "refused", detail: "workspace-root grant refused" });
					return send({ type: "error", message: "Secrets are granted per folder; there is no workspace-wide grant." });
				}
				const problem = checkFolderName(folder);
				if (problem) return send({ type: "error", message: problem });
				saveGrants(config.dataDir, withGrant(loadGrants(config.dataDir), folder, name, on));
				auditSecret(config.dataDir, { action: on ? "grant" : "revoke", name, outcome: "ok", detail: `folder ${folder}` });
				send(secretsReply());
				send(await chatList());
			} else if (msg.type === "portal-status") {
				send(await portalReply(isReauthed(reauthAt, Date.now())));
			} else if (msg.type === "portal-keygen" || msg.type === "portal-host-add" || msg.type === "portal-host-remove") {
				if (!isReauthed(reauthAt, Date.now())) return send({ type: "error", message: "Enter the app token again to change remote access." });
				try {
					if (msg.type === "portal-keygen") {
						const made = await portalStore.keygen(msg.replace === true);
						auditPortal(config.dataDir, { action: "keygen", replaced: msg.replace === true, fingerprint: made.fingerprint });
					}
					else if (msg.type === "portal-host-add") {
						const added = await portalStore.addHost({ scanId: String(msg.scanId ?? ""), name: String(msg.name ?? ""), user: String(msg.user ?? ""), confirmFingerprint: String(msg.confirmFingerprint ?? "") });
						auditPortal(config.dataDir, { action: "host-add", name: added.name, user: added.user, host: added.host, port: added.port, fingerprint: added.fingerprint });
						if (added.warning) send({ type: "error", message: `Host "${added.name}" saved, but the live portal did not register it: ${added.warning}. It will be used after the portal restarts.` });
					} else {
						const removed = await portalStore.removeHost(String(msg.name ?? ""));
						auditPortal(config.dataDir, { action: "host-remove", name: String(msg.name ?? "") });
						if (removed.warning) send({ type: "error", message: `Host removed, but the live portal did not unregister it: ${removed.warning}. It stops after the portal restarts.` });
					}
					await mcp.refreshHosts();
				} catch (error) {
					return send({ type: "error", message: userMessage(error) });
				}
				send(await portalReply(isReauthed(reauthAt, Date.now())));
			} else if (msg.type === "portal-scan") {
				if (!isReauthed(reauthAt, Date.now())) return send(reauthRefusal("scan a host for its key"));
				try {
					const scan = await portalStore.scan(String(msg.host ?? ""), msg.port === undefined ? 22 : Number(msg.port));
					send({ type: "portal-scan", ...scan });
				} catch (error) {
					send({ type: "error", message: userMessage(error) });
				}
			} else if (msg.type === "portal-test") {
				try {
					const output = await portalStore.test(String(msg.name ?? ""));
					send({ type: "portal-test", name: msg.name, ok: true, output: output.slice(0, 500) });
				} catch (error) {
					send({ type: "portal-test", name: msg.name, ok: false, output: userMessage(error).slice(0, 500) });
				}
			} else if (msg.type === "mcp-list") {
				send(mcpReply());
			} else if (msg.type === "mcp-add" || msg.type === "mcp-update" || msg.type === "mcp-remove" || msg.type === "mcp-reconnect") {
				// Reconnect only restarts a server that is already configured, so it stays open.
				if (msg.type !== "mcp-reconnect" && !isReauthed(reauthAt, Date.now())) return send(reauthRefusal("change MCP servers"));
				const name = typeof msg.name === "string" ? msg.name : "";
				let problem: string | undefined;
				if (msg.type === "mcp-add" || msg.type === "mcp-update") {
					if (typeof msg.config !== "object" || msg.config === null || Array.isArray(msg.config)) problem = "config must be an object";
					else if (msg.type === "mcp-add") problem = await mcp.add(name, msg.config);
					else if (!readMcpConfig(mcpPath).entries.some((e) => e.name === name)) problem = `No server named "${name}".`;
					else problem = await mcp.add(name, msg.config, true);
				} else if (msg.type === "mcp-remove") problem = await mcp.remove(name);
				else problem = await mcp.reconnect(name);
				if (problem) return send({ type: "error", message: problem });
				send(mcpReply());
			} else if (msg.type === "audio-url") {
				// The voice server addresses (and the optional TTS emotion tag). Everything is validated
				// before anything is saved, so a bad address or tag changes nothing; a client that sends no
				// ttsEmotion keeps the saved tag while its addresses are saved. The voice client is rebuilt
				// at once after a good save.
				if (!isReauthed(reauthAt, Date.now())) return send(reauthRefusal("change the voice server address"));
				const checkedTts = checkAudioUrl(msg.ttsUrl);
				if (!checkedTts.ok) return send({ type: "error", message: checkedTts.error });
				const checkedStt = checkAudioUrl(msg.sttUrl);
				if (!checkedStt.ok) return send({ type: "error", message: checkedStt.error });
				let checkedEmotion: string | undefined;
				if (msg.ttsEmotion !== undefined) {
					const checked = checkTtsEmotion(msg.ttsEmotion);
					if (!checked.ok) return send({ type: "error", message: checked.error });
					checkedEmotion = checked.emotion;
				}
				saveAudioUrls(config.dataDir, checkedTts.url, checkedStt.url, checkedEmotion);
				voice = makeVoice();
				send(settingsPayload());
				send(voiceMessage());
			} else if (msg.type === "voice-status") {
				send(voiceMessage());
			} else if (msg.type === "voice-stt") {
				// Base64 grows the clip by a third, so a string longer than this cannot be under the byte limit.
				if (typeof msg.audio !== "string" || !msg.audio) return send({ type: "error", message: "No recording was sent." });
				if (msg.audio.length > Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 4) return send({ type: "error", message: "The recording is too large." });
				const audio = Buffer.from(msg.audio, "base64");
				const text = await voice.transcribe(audio, typeof msg.mime === "string" ? msg.mime.slice(0, 100) : "", "en").catch(voiceFailure);
				if (text !== undefined) send({ type: "voice-text", text });
			} else if (msg.type === "voice-tts") {
				if (typeof msg.text !== "string") return send({ type: "error", message: "Nothing to read." });
				const wav = await voice.speak(msg.text).catch(voiceFailure);
				if (wav !== undefined) send({ type: "voice-audio", audio: wav.toString("base64"), mime: "audio/wav" });
			} else {
				send({ type: "error", message: "unknown message" });
			}
		} catch (error) {
			send({ type: "error", message: publicError(error) });
		}
		// Voice failures carry a message that is safe to show (VoiceError); everything else is logged and generic.
		function voiceFailure(error: unknown): undefined {
			if (error instanceof VoiceError) send({ type: "error", message: error.message });
			else send({ type: "error", message: publicError(error) });
			return undefined;
		}
	};
	// Messages run strictly in arrival order (BUG-10): openChat awaits between releasing the old shared
	// subscription and acquiring the new one, so interleaved open/new/fork messages on one socket could leak watches or leave
	// `active` pointing at a chat other than the watched one. Serializing the whole handler keeps each
	// switch atomic with respect to this socket's other messages.
	let messageQueue: Promise<void> = Promise.resolve();
	socket.on("message", (raw) => {
		messageQueue = messageQueue.then(() => handleMessage(raw)).catch((error) => send({ type: "error", message: publicError(error) }));
	});

	// Keepalive: a reverse proxy (nginx proxy manager) closes sockets that stay silent too long. Ping every 25 s;
	// a socket that did not answer the previous ping is dead and is dropped, so the client can reconnect.
	let alive = true;
	socket.on("pong", () => (alive = true));
	const heartbeat = setInterval(() => {
		if (!alive) return socket.terminate();
		alive = false;
		if (socket.readyState === socket.OPEN) socket.ping();
	}, WS_PING_MS);
	socket.on("close", async () => {
		clearInterval(heartbeat);
		leaveChat(joined, socket);
		try {
			if (joined !== undefined) await sharedChatWatches.release(joined, socket);
		} catch (error) {
			console.error("watch stop failed:", error);
		}
	});
});

server.listen(config.port, config.host, () => {
	console.log(`pi-durable-web listening on http://${config.host}:${config.port}`);
});

// Scheduled events (PLAN SE1): one tick every 30s, plus a first tick 1s after start so a restart
// catches up (latest-only) without waiting a full interval. Overlap-safe inside tickSchedules.
const SCHEDULE_TICK_MS = Number(process.env.SCHEDULE_TICK_MS ?? 30_000);
const scheduleTickError = (error: unknown) => console.error("schedule tick failed:", error);
setInterval(() => void tickSchedules().catch(scheduleTickError), SCHEDULE_TICK_MS);
setTimeout(() => void tickSchedules().catch(scheduleTickError), 1000);

// A failed background promise is logged, not allowed to take the process down silently.
process.on("unhandledRejection", (reason) => console.error("unhandled rejection:", reason));

// Server list for the browser: live status plus the problems in mcp.json as it is now.
const mcpPath = join(config.dataDir, "mcp.json");

// Remote access state for the browser: fingerprint and public key only. The private key is never sent.
async function portalReply(reauthed: boolean) {
	const connected = mcp.list().some((s) => s.name === PORTAL_SERVER && s.state === "ready");
	const configured = portalStore.configured;
	return { type: "portal", configured, reauthed, ...(await portalStore.status(connected)) };
}

// Audit of changes to remote access: names, hosts and fingerprints only, never key material.
function auditPortal(dataDir: string, entry: Record<string, unknown>): void {
	appendFileSync(join(dataDir, "portal-audit.log"), JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
}

function mcpReply() {
	const { entries, errors } = readMcpConfig(mcpPath);
	// configs lets the browser pre-fill the edit form. It includes headers and env, which are the user's own values.
	const configs = Object.fromEntries(entries.map((e) => [e.name, e.config]));
	return { type: "mcp", servers: mcp.list(), configs, configErrors: errors };
}

// Shutdown: stop accepting connections, close open sockets, then close the harness. Forced exit after 10 s.
const shutdown = async () => {
	const force = setTimeout(() => process.exit(1), 10_000);
	force.unref();
	for (const client of wss.clients) client.terminate();
	server.close();
	await workingTracker.stopAll().catch(() => {});
	await sharedChatWatches.stopAll().catch((error) => console.error("shared chat watch stop-all failed:", error));
	await mcp.stopAll().catch(() => {});
	try {
		await codemodeSandbox.close();
	} catch (error) {
		console.error("codemode sandbox close failed:", error);
	}
	try {
		await harness.close(context);
	} catch (error) {
		console.error("harness close failed:", error);
	}
	try {
		closeSharedChatStateBackend(config.dataDir);
	} catch (error) {
		console.error("chat-state backend close failed:", error);
	}
	process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

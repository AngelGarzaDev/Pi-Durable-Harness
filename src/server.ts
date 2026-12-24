import { createServer } from "node:http";
import { Readable } from "node:stream";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { ConversationBusy, LiveDoc } from "@earendil-works/pi-durable";
import { bearerKey, checkLabel, createApiKey, findApiKey, loadApiKeys, publicApiKeys, revokeApiKey } from "./secrets/api-keys.js";
import { audioUrlsNow, bootstrapPostHarness, bootstrapPreHarness, makeVoice, pruneChatMapsFor } from "./bootstrap.js";
import { DEFAULT_TTS_MODEL, isTurboTtsModel } from "./integrations/audio-settings.js";
import { deleteVoiceSample, loadVoiceSampleMeta, saveVoiceSample, setVoiceSampleEnrolled, validateVoiceSample, voiceSampleMime } from "./integrations/voice-sample.js";
import { probeTtsModels } from "./integrations/voice.js";
import type { AppContext, AppRuntime, OpenedAppContext } from "./app-context.js";
import { clampMaxContinues } from "./agent/keep-going.js";
import { latestTurnLimitCheck } from "./agent/turn-limit.js";
import { MAX_API_BODY, completionBody, errorBody, latestAnswer, modelList, parseChatRequest } from "./integrations/openai-api.js";
import { failureNotice, modelErrorEntryCommand } from "./chats/notice.js";
import { workingLabel, workingToolDetail } from "./agent/working.js";
import { livePartial } from "./agent/live-partial.js";
import { chatStats, type StatsEntry } from "./chats/chat-stats.js";
import { ViewMetrics } from "./ws/view-metrics.js";
import { SharedChatWatchRegistry, type SharedWatchHandle } from "./ws/shared-chat-watch.js";
import type { ViewPatchState } from "./ws/view-patch.js";
import { createViewPatchFanout, type ViewFanout } from "./ws/view-fanout.js";
import { WorkingTracker, type AttentionMap } from "./agent/working-watch.js";
import { AnswerSignal, checkAnswer, pendingQuestions } from "./agent/ask.js";
import { hasStrandedQueuedMessage, queuedMessages, queuedSteerNowText } from "./agent/steer.js";
import { withChatModel } from "./chats/chat-model.js";
import { closeSharedChatStateBackend } from "./chats/chat-state-shared.js";
import { PushDecisionSignal, pendingPushes } from "./git/push-approval.js";
import { runningSubagents, DelegateCancelledSignal, foregroundCancelKey, hasParkedReporter, requestDelegateCancel } from "./extensions/delegate/tool.js";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { loadConfig, proxyClientKey } from "./lib/config.js";
import { checkProviderKeyFormat, clearProviderKey, isProviderId, providerStatus, setProviderKey, PROVIDER_SECRET_BY_ID } from "./secrets/credentials.js";
import { SESSION_COOKIE, isAuthed, sessionValue, tokenMatches } from "./http/auth.js";
import { applySettings, context, listModels, modelInfo, openHarness } from "./agent/harness.js";
import { RemoteExecutionEnv } from "./lib/remote-env.js";
import { RunnerClient, type RunnerRequestInit } from "./lib/runner-client.js";
import { scopeFor } from "../shared/confine.js";
import { checkSettings, customProviderSecretName, isCustomProviderSecretName, isRegisteredCustomProviderId, isThinkingLevel, loadGitRemote, providerOf, saveGitRemote, saveSettings, type ChatSettings } from "./chats/settings.js";
import { checkRemoteUrl } from "./git/git-policy.js";
import { listPairings, loadGithubRepos } from "./git/github-repos.js";
import type { Conversation, ConversationId, ConversationRecord, ConversationWatch, Cursor, EntryId, SubmissionId, TaskId } from "@earendil-works/pi-durable";
import { collectPages, saveTitles, titleFrom } from "./chats/chats.js";
import { AGENTS_FILE, combineInstructions, newAgentsFileText, readFolderAgents, workspaceLocationText } from "./folders/agents-md.js";
import { STAGE_ID_RE, STAGING_DIR, UPLOAD_MAX_BYTES, UPLOAD_MAX_TRIES, newStageId, sanitizeRelativePath, sanitizeUploadName, uploadLimit } from "./http/uploads.js";
import { validateBrowsePath } from "./http/folder-files.js";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createHash, randomBytes } from "node:crypto";
import { PROVIDER_SECRET_NAMES, REAUTH_WINDOW_MS, auditSecret, isReauthed } from "./secrets/secret-store.js";
import { loadGrants, saveGrants, withGrant } from "./secrets/secret-grants.js";
import { effectivePushAllowed, grantAfterDecision, isAllowed, loadAllowances, saveAllowances, withAllowance } from "./git/push-allowlist.js";
import { GITHUB_TOKEN_SECRET } from "./git/git-push.js";
import { saveHiddenChats, nextVisibleChat } from "./chats/hidden-chats.js";
import { pruneSubagentParents, recordSubagentParent, saveSubagentParents, type SubagentParents } from "./chats/subagent-parents.js";
import { FOLDER_RE, WORKSPACE_ROOT, checkFolderName, defaultFolderFor, folderPath, isReservedFolderName, isUnfiledFolderName, saveChatFolders } from "./folders/chat-folder.js";
import { checkChatInstructions, saveChatInstructions } from "./chats/chat-instructions.js";
import { FolderRules, loadLegacyRules, saveLegacyRules } from "./folders/folder-rules.js";
import { pinnedMove, pinnedSet, saveFolderPins } from "./folders/folder-pins.js";
import { pruneChatActivity, saveChatActivity, stampChatActivity } from "./chats/chat-activity.js";
import { checkWorkspaceConfig, mcpDisabledFor, resolveSettings, saveWorkspaceConfigs } from "./folders/workspace-config.js";
import { planFolderDelete } from "./folders/delete-plan.js";
import { planFolderRename } from "./folders/rename-plan.js";
import { readMcpConfig } from "./integrations/mcp-config.js";
import { PORTAL_SERVER } from "./integrations/mcp.js";
import { REA_SERVER } from "./integrations/rea.js";
import { ANDROID_SERVER } from "./integrations/android.js";
import { VoiceError, MAX_AUDIO_BYTES, MAX_SPEECH_CHARS } from "./integrations/voice.js";
import { saveVoiceChats } from "./chats/voice-chats.js";
import { checkAudioUrl, checkTtsEmotion, saveAudioUrls } from "./integrations/audio-settings.js";
import { buildSearchPayload } from "./integrations/search-settings.js";
import { LoginLimiter, SECURITY_HEADERS, originAllowed } from "./lib/guard.js";
import { checkTiming, dueFires, fireRequestId, makeSchedule, newScheduleId, nextRunAfter, saveSchedules, type ScheduleRecord } from "./chats/schedule.js";
import type { ClientMessage } from "../shared/protocol.js";
// Kept as its own line: tests/protocol.test.ts pins the ClientMessage-only import above verbatim.
import type { ServerMessage, ViewMessage } from "../shared/protocol.js";
import { dispatchWsMessage, publicError } from "./ws/router.js";
import { attachVoiceSocket, buildVoiceBinaryFrame } from "./ws/voice-socket.js";
import { VoiceSpeaker, conversationReplySource, type AudioTimelineEntry } from "./voice/speaker.js";
import { makeSpokenSubmitter } from "./ws/handlers-chat.js";
import type { WsSession } from "./ws/session.js";

const config = loadConfig();
// Arch F5-1 (src/bootstrap.ts): everything the harness closures can read during resume is
// constructed by bootstrapPreHarness before openHarness below (BUG-19). Aliases keep every
// handler and closure below reading the same live objects (mutated in place, never reassigned).
const pre = await bootstrapPreHarness(config);
const accessToken = pre.accessToken;
const backend = pre.backend;
const chatFolders = pre.chatFolders;
const workspaceConfigs = pre.workspaceConfigs;
const subagentParents = pre.subagentParents;
const reviews = pre.reviews;
const thinking = pre.thinking;
const keepGoing = pre.keepGoing;
const billionContext = pre.billionContext;
const delegates = pre.delegates;
const conversationIndex = pre.conversationIndex;
const opened = await openHarness({
		config,
		folderOf: (id) => effectiveFolderOf(id),
		scopeOf: (id) => scopeFor(effectiveFolderOf(id), workspaceConfigs[effectiveFolderOf(id)]?.scope === "workspace", internetFor(id)),
		browserOf: (id) => internetOn(effectiveFolderOf(id)),
		registerChildFolder: (childId, parentId, agent) => {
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
		},
		contextLimitOf: (id) => pre.contextLimitResolver.fn?.(id),
		harnessSettings: pre.harnessSettings,
	});
// Arch F5-2 (src/bootstrap.ts): the post-harness stores/loads run only after openHarness has
// returned (its resume closures above capture pre only, never ctx — the F5-1 TDZ rule). ctx is
// assembled here, before applyChat(root) below; the startup prune + conversationIndex fill stays
// server-side after applyChat further down (fail-open, order preserved).
const post = await bootstrapPostHarness(pre, opened);
const { harness, root, models, delegateCounts, contextLimits, enforcement, liveConversations, credentials, secretStore, customProviders, secretKeys, mcp, runnerUrl, runnerToken, codemodeSandbox, codemodeFunnel, billionContextFunnel } = opened;
const runnerClient = new RunnerClient({ baseUrl: runnerUrl, token: runnerToken });
// The folder rules (AGENTS.md) as last read. Refreshed before each request in the folder.
const folderRules = new FolderRules(
	{
		read: (folder) => readAgents(folder),
		write: (folder, text) => writeAgents(folder, text),
	},
	loadLegacyRules(config.dataDir),
	(map) => saveLegacyRules(config.dataDir, map),
);
const ctx: AppContext = {
	config: pre.config,
	accessToken: pre.accessToken,
	backend: pre.backend,
	explicitStops: post.explicitStops,
	chatModels: post.chatModels,
	chatState: post.chatState,
	watchTurnLimit: post.watchTurnLimit,
	harness: opened.harness,
	root: opened.root,
	models: opened.models,
	credentials: opened.credentials,
	secretStore: opened.secretStore,
	customProviders: opened.customProviders,
	searchSettings: opened.searchSettings,
	secretKeys: opened.secretKeys,
	delegateCounts: opened.delegateCounts,
	contextLimits: opened.contextLimits,
	enforcement: opened.enforcement,
	liveConversations: opened.liveConversations,
	codemodeSandbox: opened.codemodeSandbox,
	codemodeFunnel: opened.codemodeFunnel,
	mcp: opened.mcp,
	runnerUrl: opened.runnerUrl,
	runnerToken: opened.runnerToken,
	settings: post.settings,
	voice: post.voice,
	turn: post.turn,
	schedules: post.schedules,
	voiceChats: post.voiceChats,
	folderPins: post.folderPins,
	chatOrder: post.chatOrder,
	pendingFolderNotice: pre.pendingFolderNotice,
	portalStore: post.portalStore,
	folderRules,
	titles: post.titles,
	chatInstructions: post.chatInstructions,
	hiddenChats: post.hiddenChats,
	chatActivity: post.chatActivity,
	chatFolders: pre.chatFolders,
	workspaceConfigs: pre.workspaceConfigs,
	subagentParents: pre.subagentParents,
	reviews: pre.reviews,
	thinking: pre.thinking,
	keepGoing: pre.keepGoing,
	billionContext: pre.billionContext,
	delegates: pre.delegates,
	conversationIndex: pre.conversationIndex,
	// F5-3 placeholder: filled with the real runtime singletons right after the
	// shared-chat-watch registry is constructed below (nothing reads ctx.runtime before
	// then — WorkingTracker/registry ctors fire no callbacks; see the assignment site).
	runtime: undefined as unknown as AppRuntime,
};
// BC-LIMIT: the live context-limit resolver, assigned here (after ctx exists, before applyChat(root) and harness.resume() below). Delegate children keep no limit: they are excluded by the same predicate applyChat uses (a taskOwned index record, a subagentParents entry, or a delegate budget record), and the map fallback never holds an entry for them. A settings-resolution failure answers undefined rather than breaking a request.
pre.contextLimitResolver.fn = (id) => {
	try {
		if (conversationIndex.get(id)?.taskOwned === true || subagentParents[String(id)] !== undefined || delegates.budgetFor(String(id))?.parentId !== undefined) return undefined;
		return settingsFor(id).contextLimit;
	} catch {
		return undefined;
	}
};
// In-place-mutated maps/objects (never reassigned) may alias the ctx fields, so existing read
// sites keep reading the same live objects. The reassigned fields (settings, schedules,
// folderPins, voice, voiceChats, pendingFolderNotice) are always read/written as ctx.<field>.
const explicitStops = ctx.explicitStops;
const chatModels = ctx.chatModels;
const chatState = ctx.chatState;
const watchTurnLimit = ctx.watchTurnLimit;
const portalStore = ctx.portalStore;
const titles = ctx.titles;
const chatInstructions = ctx.chatInstructions;
const hiddenChats = ctx.hiddenChats;
const chatActivity = ctx.chatActivity;
// Key status for every provider, in one payload (anthropic field kept for older clients).
async function authPayload(): Promise<ServerMessage> {
	const providers: Record<string, Awaited<ReturnType<typeof providerStatus>>> = {};
	for (const id of Object.keys(PROVIDER_SECRET_BY_ID)) providers[id] = await providerStatus(credentials, id, secretKeys[id as keyof typeof secretKeys] ?? false);
	for (const id of customProviders.ids()) providers[id] = await providerStatus(credentials, id, false);
	return { type: "auth", anthropic: providers.anthropic, providers };
}
function providerOfMsg(v: unknown): string | undefined {
	// Missing (undefined) stays undefined so callers can fall back (the review handler uses the saved
	// provider, BUG-13); an unrecognised value is "__invalid__", which callers reject.
	return v === undefined ? undefined : typeof v === "string" && (isProviderId(v) || isRegisteredCustomProviderId(v)) ? v : "__invalid__";
}
// When an MCP server or portal host appears, disappears or reconnects, re-apply every chat so its switches match.
mcp.onChange = () => void applyToAll(ctx.settings).catch(() => {});
function voiceMessage(): ServerMessage {
	return { type: "voice", available: ctx.voice.available, ttsAvailable: ctx.voice.ttsAvailable, sttAvailable: ctx.voice.sttAvailable, maxSpeechChars: MAX_SPEECH_CHARS };
}
function schedulesPayload(): ServerMessage {
	return { type: "schedules", schedules: ctx.schedules };
}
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
function settingsFor(id: unknown, global: ChatSettings = ctx.settings, includeChatModel = true): ChatSettings & { warning?: string } {
	const folder = folderOf(id);
	const base = resolveSettings(global, folder ? workspaceConfigs[folder] : undefined, (m, p) => modelInfo(models, m, p));
	if (!includeChatModel) return base;
	return withChatModel(base, chatModels.get(Number(id)), (m, p) => modelInfo(models, m, p));
}
// The model a chat-view payload reports: the effective model (the chat's own override included), plus the
// inherited default (folder, then global) it falls back to. Callers pass the already-resolved effective settings.
function modelPayloadFor(id: unknown, eff: ChatSettings) {
	const inherited = settingsFor(id, ctx.settings, false);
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
async function applyChat(conv: Conversation, id: unknown, global: ChatSettings = ctx.settings) {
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
	// CHILD-SETTINGS: a subagent chat keeps its spawn-time role; its per-chat switches are read by
	// its parent id (falling back to its own id for pre-existing children with no parent entry).
	// Reviewer MEDIUM: a task-owned child whose subagentParents entry was pruned (parent hard-gone)
	// still has its delegate budget record, which carries the parent id — prefer it over own id so
	// switch defaults (on) cannot silently re-enable folding/delegates/tools the spawn removed.
	const parentInfo = subagentParents[String(id)];
	const isChild = conversationIndex.get(Number(id))?.taskOwned === true || parentInfo !== undefined || delegates.budgetFor(String(id))?.parentId !== undefined;
	const switchId = parentInfo?.parentId ?? delegates.budgetFor(String(id))?.parentId ?? id;
	const voiceNoTools = isVoiceChat(switchId) && !voiceToolsOn(folder);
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
	// RULES-RESTART: folder rules are empty after a start until a folder is read, so the first
	// re-apply in an unread folder (settings save / MCP reconnect) would drop AGENTS.md from
	// instructions. Ensure reads each folder once per start; on failure keepInstructions makes
	// applySettings leave the stored instructions untouched. Subagents keep spawn instructions.
	let keepInstructions = false;
	if (!isChild) keepInstructions = !(await folderRules.ensure(folder));
	await applySettings(conv, models, settingsFor(id, global), {
		instructions: effectiveInstructions(id),
		location: locationFor(id),
		cwd: folderPath(folder),
		// Voice chats run with no tools and no MCP servers, whatever the folder allows in the browser.
		disabledMcp,
		noTools: voiceNoTools,
		keepGoing: keepGoing.isOn(Number(switchId)),
		billionContext: billionContext.isOn(Number(switchId)),
		delegates: delegates.isOn(Number(switchId)),
		child: isChild,
		keepInstructions,
		thinkingLevel: thinking.get(Number(id)) ?? undefined,
		contextLimits,
		conversations: liveConversations,
		// The browser tool needs the folder's Internet switch on (it runs in its own container, so confined chats are safe), and voice chats running without tools never get it.
		browser: internetOn(folder) && !voiceNoTools,
		rea: reaOn,
		android: androidOn,
		codemodeFunnel,
		billionContextFunnel,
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
	return Object.values(ctx.voiceChats).includes(String(id));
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
	const existing = ctx.voiceChats[folder];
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
	ctx.voiceChats[folder] = String(conv.id);
	saveVoiceChats(config.dataDir, ctx.voiceChats, backend);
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
// RULES-RESTART step 3: resume only now that applyChat(root) has applied the real
// folder/chat setup — resuming inside openHarness let an unfinished root run send its
// first request under the bare no-options apply (generic instructions, stubs on).
harness.resume();
const publicDir = join(fileURLToPath(new URL(".", import.meta.url)), "..", "public");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".wasm": "application/wasm", ".onnx": "application/octet-stream" };
// Only these files are served. Nothing else under public/ is reachable. The list is built from disk at
// startup (PR7-1): recursive files-only walk with the TYPES extension allowlist, so vendor/*.txt-style
// strays stay unreachable while new browser modules need no server edit. Membership in this set is the
// static route's only traversal guard, so the walk must stay files-with-allowed-extensions only.
function servedPublicFiles(dir: string, prefix = ""): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) out.push(...servedPublicFiles(join(dir, entry.name), rel));
		else if (entry.isFile() && extname(entry.name) in TYPES) out.push(rel);
	}
	return out;
}
const PUBLIC_FILES = new Set(servedPublicFiles(publicDir));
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

// userMessage/publicError moved verbatim to src/ws/errors.ts in Arch F PR2-6 (dispatch owns error mapping).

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

async function readBodyBytes(req: import("node:http").IncomingMessage, limit: number): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		size += (chunk as Buffer).length;
		if (size > limit) throw new Error("body too large");
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks);
}

// GET /tts-models: probe the configured TTS server (saved URL only, never request-supplied) for its
// model list so the Voice panel dropdown can offer real choices. Fallbacks (current saved model and
// the turbo default) keep the list usable when the server is off or exposes no models endpoint.
async function handleTtsModels(res: import("node:http").ServerResponse): Promise<void> {
	const reply = (status: number, payload: unknown): void => { res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload)); };
	const urls = audioUrlsNow(config);
	const probed = urls.ttsUrl ? await probeTtsModels(urls.ttsUrl) : { models: [] as string[], reachable: false };
	const models: string[] = [];
	const seen = new Set<string>();
	for (const id of [...probed.models, urls.ttsModel, ...(probed.models.length ? [] : [DEFAULT_TTS_MODEL])]) {
		const t = typeof id === "string" ? id.trim() : "";
		const key = t.toLowerCase();
		if (t && !seen.has(key)) { seen.add(key); models.push(t); }
	}
	const notice = probed.reachable ? undefined : urls.ttsUrl ? "Could not reach the TTS server; showing saved/default models." : "No TTS server address is configured; showing saved/default models.";
	reply(200, { ok: true, models, reachable: probed.reachable, configured: !!urls.ttsUrl, ...(notice ? { notice } : {}) });
}
// POST /voice-sample: raw sample bytes as the body, file name in x-file-name (URL-encoded), the same shape
// as /upload but app-side only: a voice sample must never land in a runner workspace. Authenticated like
// every non-open path above. The sample is saved unenrolled, then enrolment with the configured TTS server
// is attempted only for a non-default model (the default turbo server rejects a voice field).
async function handleVoiceSamplePost(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse): Promise<void> {
	const reply = (status: number, payload: unknown): void => { res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload)); };
	if (Number(req.headers["content-length"] ?? 0) > MAX_AUDIO_BYTES) {
		req.resume();
		return reply(413, { ok: false, error: "The voice sample is too large (10 MB maximum)." });
	}
	let bytes: Buffer;
	try {
		bytes = await readBodyBytes(req, MAX_AUDIO_BYTES);
	} catch {
		return reply(413, { ok: false, error: "The voice sample is too large (10 MB maximum)." });
	}
	let decoded = "";
	try { decoded = decodeURIComponent(String(req.headers["x-file-name"] ?? "")); } catch { decoded = ""; }
	const checked = validateVoiceSample(bytes, decoded);
	if (!checked.ok) return reply(checked.status, { ok: false, error: checked.error });
	let meta = saveVoiceSample(config.dataDir, bytes, decoded, checked.ext);
	let notice: string | undefined;
	const urls = audioUrlsNow(config);
	if (!isTurboTtsModel(urls.ttsModel)) {
		if (ctx.voice.ttsAvailable) {
			try {
				await ctx.voice.enrollVoice(bytes, decoded, voiceSampleMime(checked.ext));
				meta = setVoiceSampleEnrolled(config.dataDir, true, meta) ?? meta;
			} catch (error) {
				console.error("voice sample enrolment failed:", error);
				notice = "Saved, but the TTS server could not enrol it yet. Check the TTS address and model, then save the Voice server settings again.";
			}
		} else {
			notice = "Saved. It will enrol when a TTS server address is set and the Voice server settings are saved.";
		}
	} else {
		notice = "Saved. It will enrol when the TTS model is changed from the default turbo model (which cannot clone voices) and the Voice server settings are saved.";
	}
	const current = loadVoiceSampleMeta(config.dataDir);
	try { ctx.voice = makeVoice(config); } catch (error) { console.error("voice client rebuild failed after saving voice sample:", error); }
	if (current === null) return reply(200, { ok: true, hasTtsVoiceSample: false, ttsVoiceSample: null, enrolled: false, ...(notice ? { notice } : {}) });
	reply(200, { ok: true, hasTtsVoiceSample: true, ttsVoiceSample: current, enrolled: current.enrolled, ...(notice ? { notice } : {}) });
}

// DELETE /voice-sample: deregisters an enrolled voice best-effort, then removes the sample and its
// settings metadata. Speech falls back to the server default voice at once (the client is rebuilt).
async function handleVoiceSampleDelete(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse): Promise<void> {
	const reply = (status: number, payload: unknown): void => { res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload)); };
	const before = loadVoiceSampleMeta(config.dataDir);
	let notice: string | undefined;
	if (before?.enrolled && ctx.voice.ttsAvailable && !isTurboTtsModel(audioUrlsNow(config).ttsModel)) {
		try { await ctx.voice.deregisterVoice(); } catch (error) {
			console.error("voice sample deregistration failed:", error);
			notice = "Removed here, but the TTS server could not remove its copy of the voice; delete it there too.";
		}
	}
	deleteVoiceSample(config.dataDir);
	try { ctx.voice = makeVoice(config); } catch (error) { console.error("voice client rebuild failed after deleting voice sample:", error); }
	reply(200, { ok: true, hasTtsVoiceSample: false, ttsVoiceSample: null, ...(notice ? { notice } : {}) });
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
	if (url.pathname === "/tts-models" && req.method === "GET") {
		await handleTtsModels(res).catch((error) => {
			if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: publicError(error) }));
		});
		return;
	}
	if (url.pathname === "/voice-sample" && req.method === "POST") {
		await handleVoiceSamplePost(req, res).catch((error) => {
			if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: publicError(error) }));
		});
		return;
	}
	if (url.pathname === "/voice-sample" && req.method === "DELETE") {
		await handleVoiceSampleDelete(req, res).catch((error) => {
			if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: publicError(error) }));
		});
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
		if (url.pathname === "/folder-files" && req.method === "GET") {
		await handleFolderFilesList(req, res, url).catch((error) => {
			if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: publicError(error) }));
		});
		return;
	}
	if (url.pathname === "/folder-files/download" && req.method === "GET") {
		await handleFolderFilesDownload(req, res, url).catch((error) => {
			if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: publicError(error) }));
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
function settingsPayload(): ServerMessage {
	const info = modelInfo(models, ctx.settings.modelId, providerOf(ctx.settings));
	const urls = audioUrlsNow(config);
	const sampleMeta = loadVoiceSampleMeta(config.dataDir);
	return { type: "settings", settings: ctx.settings, models: listModels(models), contextWindow: info?.contextWindow ?? 0, gitRemoteUrl: loadGitRemote(config.dataDir) || config.gitRemoteUrl, githubRepos: listPairings(loadGithubRepos(config.dataDir)), ttsUrl: urls.ttsUrl, sttUrl: urls.sttUrl, ttsEmotion: urls.ttsEmotion, ttsModel: urls.ttsModel, hasTtsVoiceSample: sampleMeta !== null, ttsVoiceSample: sampleMeta, search: buildSearchPayload(ctx.searchSettings.load(), ctx.secretStore), version: config.version, gitSha: config.gitSha, customProviders: ctx.customProviders.list().map((def) => ({ ...def, hasKey: ctx.secretStore.has(customProviderSecretName(def.id)) })) };
}

// Every chat, following the cursor past the 200-row page size (review F10: the list used to stop at 200).
async function allConversations(): Promise<ConversationRecord[]> {
	return collectPages<ConversationRecord, Cursor>((cursor) =>
		harness.commit(async (tx) => tx.scanConversations({}, 200, cursor), context));
}

// All chats in the harness, with titles and the fork parent. The root chat is listed too.
// granted lists the folders whose tools have a secret grant (the sidebar shows a badge for them).
// Bug H (F5-2): one startup prune of both per-chat maps, anchored here (after openHarness,
// applyChat(root) and the RULES-RESTART resume ran above) and fail-open. The keep-set is
// every known conversation id —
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
		const message: ServerMessage = { type: "chats-working", working, attention, failed: workingTracker.failedMap() };
		const payload = JSON.stringify(message);
		for (const client of wss.clients) if (client.readyState === client.OPEN) client.send(payload);
	},
	{
		onIdle: (id) => stampActivity(id),
		// VF1: persist each new model_error as a durable transcript entry (tracker dedupes by taskId;
		// seeding never fires). Best-effort: a failed write logs and never breaks tracking.
		onFailure: (id, failure) => {
			void (async () => {
				const conv = await harness.conversation(id as unknown as ConversationId, context);
				if (!conv) { console.error("model-error entry write skipped: no conversation for chat " + id); return; }
				const settled = await (await conv.submit(modelErrorEntryCommand(failure), context)).wait(context);
				if (settled.status !== "done") console.error(`model-error entry was not recorded for chat ${id} (${settled.reason})`);
			})().catch((error) => console.error("model-error entry write failed:", error));
		},
	},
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

async function chatList(): Promise<{ type: "chats"; chats: { id: number; title: string; parentId?: number; folder: string; working: string | null; updatedAt: number | null; failed: string | null }[]; granted: string[]; pinned: string[]; chatOrder: Record<string, number[]>; mainId: number; attention: AttentionMap }> {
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
	return { type: "chats", chats, granted, pinned: ctx.folderPins, chatOrder: ctx.chatOrder, mainId: root.id, attention: workingTracker.attentionMap() };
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

// Folder file browser (FOLDER-FILES): ?folder=<name> (known folder) or ?chat=<id> (that chat's folder),
// the same resolution uploads use. "folder" in replies is the canonical folder name.
function browseTarget(url: URL): { folder: string; dir: string } | { status: number; error: string } {
	const target = uploadDir(url);
	if ("error" in target) return target;
	const folder = url.searchParams.get("folder") ?? folderOf(url.searchParams.get("chat") ?? "");
	return { folder, dir: target.dir };
}

function browseErrorStatus(error: unknown): number {
	const code = (error as { code?: string } | null)?.code;
	if (code === "permission_denied" || code === "invalid" || code === "not_directory" || code === "is_directory") return 400;
	if (code === "not_found") return 404;
	return 502;
}

function browseErrorText(error: unknown, fallback: string): string {
	const message = (error as { message?: string } | null)?.message;
	return typeof message === "string" && message !== "" ? message : fallback;
}

// GET /folder-files?folder=..|chat=..&path=<relative dir>: JSON listing of one directory (dotfiles hidden).
async function handleFolderFilesList(_req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL) {
	const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
	const target = browseTarget(url);
	if ("error" in target) return send(target.status, { ok: false, error: target.error });
	const rel = validateBrowsePath(url.searchParams.get("path"));
	if (rel === undefined) return send(400, { ok: false, error: "Invalid path." });
	const env = new RemoteExecutionEnv(runnerUrl, runnerToken, target.dir, () => scopeFor(target.folder, false));
	let listed: Awaited<ReturnType<RemoteExecutionEnv["listDir"]>>;
	try {
		listed = await env.listDir(rel === "" ? target.dir : target.dir + "/" + rel, BACKGROUND_CONTEXT);
	} catch {
		return send(502, { ok: false, error: "Could not reach the runner." });
	}
	if (!listed.ok) return send(browseErrorStatus(listed.error), { ok: false, error: browseErrorText(listed.error, "Could not list that folder.") });
	return send(200, {
		ok: true,
		folder: target.folder,
		path: rel,
		entries: listed.value.map((e) => ({ name: e.name, kind: e.kind, size: e.size, mtimeMs: e.mtimeMs })),
	});
}

// GET /folder-files/download?folder=..|chat=..&path=<relative file>: streams the file as an attachment.
// The reader opens with noFollow and the worker refuses any symlinked component, so a download cannot
// escape the folder through a planted link.
async function handleFolderFilesDownload(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL) {
	const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
	const target = browseTarget(url);
	if ("error" in target) return send(target.status, { ok: false, error: target.error });
	const rel = validateBrowsePath(url.searchParams.get("path"));
	if (rel === undefined || rel === "") return send(400, { ok: false, error: "Say which file to download." });
	const env = new RemoteExecutionEnv(runnerUrl, runnerToken, target.dir, () => scopeFor(target.folder, false));
	let opened: Awaited<ReturnType<RemoteExecutionEnv["openBinaryReader"]>>;
	try {
		opened = await env.openBinaryReader(target.dir + "/" + rel, { noFollow: true }, BACKGROUND_CONTEXT);
	} catch {
		return send(502, { ok: false, error: "Could not reach the runner." });
	}
	if (!opened.ok) return send(browseErrorStatus(opened.error), { ok: false, error: browseErrorText(opened.error, "Could not open that file.") });
	const reader = opened.value;
	let info: Awaited<ReturnType<typeof reader.info>>;
	try {
		info = await reader.info(BACKGROUND_CONTEXT);
	} catch {
		try { await reader.close(BACKGROUND_CONTEXT); } catch { /* already gone */ }
		return send(502, { ok: false, error: "Could not reach the runner." });
	}
	try {
		if (!info.ok) return send(browseErrorStatus(info.error), { ok: false, error: browseErrorText(info.error, "Could not open that file.") });
		if (info.value.kind !== "file") return send(400, { ok: false, error: "That is not a file." });
		const name = rel.split("/").pop() ?? "file";
		const ascii = name.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
		res.writeHead(200, {
			"content-type": "application/octet-stream",
			"content-length": String(info.value.size),
			"content-disposition": "attachment; filename=\"" + ascii + "\"; filename*=UTF-8''" + encodeURIComponent(name).replace(/'/g, "%27"),
			"x-content-type-options": "nosniff",
			"cache-control": "no-store",
		});
		let offset = 0;
		while (offset < info.value.size) {
			if (res.destroyed || req.destroyed) break;
			const chunk = await reader.read(offset, Math.min(256 * 1024, info.value.size - offset), BACKGROUND_CONTEXT);
			if (!chunk.ok) { res.destroy(); return; }
			if (chunk.value.length === 0) { res.destroy(); return; }
			offset += chunk.value.length;
			if (!res.write(Buffer.from(chunk.value))) {
				await new Promise<void>((resolve) => {
					const done = () => { res.off("drain", done); res.off("close", done); resolve(); };
					res.once("drain", done);
					res.once("close", done);
				});
				if (res.destroyed || req.destroyed) break;
			}
		}
		res.end();
	} catch {
		res.destroy();
	} finally {
		try { await reader.close(BACKGROUND_CONTEXT); } catch { /* already gone */ }
	}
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
		r = await runnerClient.request("/v1/upload", {
			method: "POST",
			duplex: "half",
			headers: { "x-upload-path": path, "x-upload-tries": String(tries), "content-type": "application/octet-stream" },
			body: Readable.toWeb(limit.stream) as ReadableStream,
		} as RunnerRequestInit);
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
		const r = await runnerClient.request(route, {
			method: "POST",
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
		const r = await runnerClient.request("/v1/folder/delete", {
			method: "POST",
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
		const r = await runnerClient.request("/v1/folder/rename", {
			method: "POST",
			body: JSON.stringify({ folder: name, newFolder: newName }),
		});
		const data = (await r.json().catch(() => ({ ok: false }))) as { ok?: boolean };
		return r.ok && data.ok === true;
	} catch {
		return false;
	}
}

// The workspace view: its instructions, its config (only the fields it sets), what those resolve to, and the MCP servers.
async function workspaceReply(folder: string): Promise<ServerMessage> {
	const chats = Object.values(chatFolders).filter((f) => f === folder).length;
	const cfg = workspaceConfigs[folder] ?? {};
	const sample = Object.keys(chatFolders).find((id) => chatFolders[id] === folder);
	const effective = settingsFor(sample ?? "", ctx.settings, false);
	return {
		type: "workspace",
		folder,
		chats,
		config: cfg,
		effective: { provider: providerOf(effective), modelId: effective.modelId, contextLimit: effective.contextLimit, maxTurns: effective.maxTurns },
		warning: effective.warning ?? null,
		voiceTools: cfg.voiceTools === true,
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
		// Settings are already persisted before this runs, so one chat failing to apply must not flip the
		// settings reply to a failure: log it and keep applying to the rest.
		try {
			const conv = await harness.conversation(r.id, context);
			if (conv) await applyChat(conv, r.id, next);
		} catch (error) {
			console.error(`applying settings to chat ${r.id} failed:`, error);
		}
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
// Cross-site WebSocket hijacking: a browser page from another origin sends its own Origin header, so refuse it.
// Both servers share this one check (main /ws and voice /ws/voice, PLAN V0-2).
const verifyWsClient = ({ req }: { req: import("node:http").IncomingMessage }) =>
	originAllowed(req.headers.origin, req.headers.host) && isAuthed(req.headers.cookie, accessToken);
const wss = new WebSocketServer({
	noServer: true,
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
	verifyClient: verifyWsClient,
});
// Voice socket (PLAN V0-2): per-message compression stays off (the ws default), so a slow
// speech call on this socket can never delay the main socket. ctx.voice is read fresh per
// request inside the session, so an audio-url save rebuild takes effect at once.
const voiceWss = new WebSocketServer({
	noServer: true,
	path: "/ws/voice",
	maxPayload: MAX_WS_MESSAGE,
	verifyClient: verifyWsClient,
});
// B2: per-chat reply audio timelines (latest streamed reply per chat), read by
// the voice session when a barge-in confirms so the heard-text note can be built.
const replyTimelines = new Map<string, AudioTimelineEntry[]>();
const getReplyTimeline = (chatId: string | number | null): AudioTimelineEntry[] | undefined =>
	chatId === null ? undefined : replyTimelines.get(String(chatId));
attachVoiceSocket(voiceWss, {
	getVoiceClient: () => ctx.voice,
	getTurnClient: () => ctx.turn,
	turnFallbackSilenceMs: ctx.config.turnFallbackSilenceMs,
	submitSpoken: makeSpokenSubmitter(ctx, {
		folderOf: (id) => folderOf(id),
		applyChat: (conv, id) => applyChat(conv, id),
		stampActivity: (id) => stampActivity(id as string | number),
		chatList: () => chatList(),
		conversation: (chatId) => ctx.harness.conversation(chatId as unknown as ConversationId, context).catch(() => undefined),
	}),
	// B2: the interrupted reply's audio timeline, registered per chat when a
	// streamed reply finishes/aborts so the barge-in heard-text note can read it.
	getReplyTimeline,
	interruptMode: ctx.config.voiceInterruptMode,
	stopRun: async (chatId) => {
		if (typeof chatId !== "number" && typeof chatId !== "string") return;
		// No catch: a failed lookup rejects to the voice session, which logs it —
		// a silently swallowed failure would leave the run alive after a confirm.
		const conv = await harness.conversation(chatId as unknown as ConversationId, context);
		if (conv === undefined) return;
		explicitStops.set(conv.id);
		await conv.abort(context);
	},
	// S1a: stream the spoken reply live from the chat's run (see voice/speaker.ts).
	// The saved reply entry is authoritative at the end (finalText); a chat that
	// cannot be opened simply never starts (the client keeps its other paths).
	startReply: async ({ turnId, chatId, signal, send, sendAudio }) => {
		if (typeof chatId !== "number" && typeof chatId !== "string") return;
		replyTimelines.delete(String(chatId)); // B2: a new reply attempt invalidates any stale timeline
		let conv = watchConversations.get(String(chatId));
		conv ??= await harness.conversation(chatId as unknown as ConversationId, context).catch(() => undefined);
		if (conv === undefined) return;
		if (signal.aborted) return;
		const speaker = new VoiceSpeaker({
			speakStream: (text, onPcm, sig) => ctx.voice.speakStream(text, onPcm, sig),
			sendPcm: (id, pcm) => sendAudio(buildVoiceBinaryFrame(2, id, pcm)),
			sendText: send,
		});
		const source = conversationReplySource({
			watch: async () => {
				const h = await conv.watch(context);
				return {
					value: h.value,
					start: (cb) => { h.start(async (call) => { cb(call.kind === "value" ? { kind: "value", value: call.value } : { kind: call.kind }); }); },
					stop: () => h.stop(),
				};
			},
		}, { signal });
		const speakPromise = speaker.speakTurn({
			turnId, chatId, signal,
			snapshots: source.snapshots,
			finalText: async () => {
				const page = await conv.entries({}, 10, undefined, context);
				return latestAnswer(page.items) ?? "";
			},
			toolRunningSince: source.toolRunningSince,
		});
		// Register the LIVE timeline array now (speakTurn assigns it synchronously):
		// a barge-in confirm reads it mid-reply, long before speakTurn returns.
		replyTimelines.set(String(chatId), speaker.timeline);
		await speakPromise;
	},
	publicError,
	pingMs: WS_PING_MS,
});
// Both servers are noServer: route the HTTP upgrade by path ourselves (/ws existing,
// /ws/voice new); anything else is not a WebSocket endpoint we serve.
server.on("upgrade", (req, socket, head) => {
	let pathname = "";
	try {
		pathname = new URL(req.url ?? "/", "http://localhost").pathname;
	} catch {
		socket.destroy();
		return;
	}
	const target = pathname === "/ws" ? wss : pathname === "/ws/voice" ? voiceWss : undefined;
	if (!target) {
		socket.destroy();
		return;
	}
	try {
		target.handleUpgrade(req, socket, head, (client) => target.emit("connection", client, req));
	} catch {
		socket.destroy();
	}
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
function broadcastToChat(conversationId: string, payload: ServerMessage): void {
	for (const socket of chatSockets.get(conversationId) ?? []) if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
}
function leaveChat(conversationId: string | undefined, socket: WebSocket): void {
	fanout.forgetSocket(socket);
	if (conversationId === undefined) return;
	const members = chatSockets.get(conversationId);
	members?.delete(socket);
	if (members?.size === 0) chatSockets.delete(conversationId);
}
// Arch C3b: one shared watch per chat for all viewing sockets (src/ws/shared-chat-watch.ts), so an
// update is built, stringified, sent-counted and drained once and fanned out to every socket
// showing the chat. openChat records the chat's Conversation here before acquiring, so the
// start adapter can create the chat's single conversation watch without a harness lookup; the entry is dropped
// when that watch stops (identity-checked, so a newer joiner's handle is never evicted).
const watchConversations = new Map<string, Conversation>();
// buildText hands its stringify time to deliver through this map: the registry calls buildText
// then deliver synchronously back to back, so the pairing cannot interleave.
const fanoutStringifyMs = new Map<string, number>();
// Arch E2 view patches: per-chat last-broadcast baseline and per-socket applied seq, diffed by
// src/ws/view-patch.ts. buildText stashes its diff outcome here for deliver (same synchronous
// pairing as fanoutStringifyMs above): deliver sends the identical patch text to baseline-
// matched sockets and the full view built for this flush to the rest.
const viewPatchStates = new Map<string, ViewPatchState>();
const viewPatchBaselines = new WeakMap<WebSocket, number>();
// The exact watch value behind viewPatchStates' last broadcast, so joiner/resync fulls can
// rebuild the identical baseline snapshot (seq, entries, settings) instead of the possibly
// coalesce-pending latest value. Committed and deleted together with the state (E2 review).
const viewPatchLastValue = new Map<string, ConversationWatch["value"]>();
// The last broadcast full payload itself (incl. seq): settings fields are read live by
// buildViewPayload and are NOT part of the watch value, so joiner/resync must resend this
// snapshot verbatim to match the broadcast baseline exactly (branch-review MEDIUM fix).
const viewPatchLastFull = new Map<string, ViewMessage>();
const fanoutPatch = new Map<string, { kind: "full"; seq: number } | { kind: "patch"; seq: number; baseSeq: number; fullPayload: ViewMessage }>();
// Arch E-followup2: buildText/deliver/baseline/resync wiring lives in src/ws/view-fanout.ts
// (unit-tested in tests/view-patch-wiring.test.ts); the server keeps owning the maps above.
const fanout: ViewFanout<ConversationWatch["value"], WebSocket> = createViewPatchFanout({
	maps: { states: viewPatchStates, baselines: viewPatchBaselines, lastValue: viewPatchLastValue, lastFull: viewPatchLastFull, stash: fanoutPatch, stringifyMs: fanoutStringifyMs },
	buildFull(chatId, value) {
		const conv = watchConversations.get(chatId);
		if (conv === undefined) throw new Error(`shared chat watch ${chatId} has no conversation`);
		return buildViewPayload(conv, value, settingsFor(conv.id), statsForConversation(conv));
	},
	socketsFor: (chatId) => chatSockets.get(chatId) ?? [],
	recordBuild: (chatId, ms, entries) => viewMetrics.recordBuild(chatId, ms, entries),
	recordSent: (chatId, bytes, stringifyMs) => viewMetrics.recordSent(chatId, bytes, stringifyMs),
	currentValue: (chatId) => sharedChatWatches.get(chatId)?.getValue(),
});
// Footer statistics (cost, tokens, cache, context fill) from the view's pi.usage ledger + window.
function statsForConversation(conv: Conversation) {
	return (view: { docs?: Record<string, unknown>; entries?: readonly StatsEntry[] }) => {
		const eff = settingsFor(conv.id);
		const info = modelInfo(models, eff.modelId, eff.provider);
		return chatStats(view.docs, view.entries, eff.contextLimit, info?.contextWindow ?? 0, enforcement.stateFor(Number(conv.id)));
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
	void refreshParkedReporter(conv);
	if (!hasStrandedQueuedMessage(docs, explicitStops.isStopped(conv.id))) return;
	await conv.submit({ type: "continue" }, context).catch(() => {});
}
// Bug E follow-up: a report parked behind a Stop has no queued inbox item, so no held card
// exists to click. This per-chat cache (refreshed fire-and-forget at open/drain) lets the
// view synthesise the same held card; deliver-now re-checks server-side regardless, and
// the card may appear on the next view tick after the reporter parks.
const parkedReporters = new Map<string, boolean>();
const parkedRefreshSeq = new Map<string, number>();
async function refreshParkedReporter(conv: Conversation): Promise<void> {
	const key = String(conv.id);
	const seq = (parkedRefreshSeq.get(key) ?? 0) + 1;
	parkedRefreshSeq.set(key, seq);
	const parked = await hasParkedReporter({ conversationId: conv.id, commit: (change, ctx2) => conv.commit(change, ctx2) }, context);
	if (parkedRefreshSeq.get(key) !== seq) return; // superseded by a newer refresh: never overwrite its result
	if (parked) parkedReporters.set(key, true);
	else parkedReporters.delete(key);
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
			if (conv !== undefined && watchConversations.get(chatId) === conv) {
				watchConversations.delete(chatId);
				fanout.dropBaseline(chatId);
			}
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
							// Arch E2: drop the patch baseline so the next value flushes as a full view to every socket (a failed call may replace entries wholesale; a patch against the stale baseline could silently diverge clients).
							fanout.dropBaseline(chatId);
							const message: ServerMessage = { type: "error", message: publicError(call) };
							const text = JSON.stringify(message);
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
		return fanout.buildText(chatId, value);
	},
	deliver(chatId, text, subscribers) {
		fanout.deliver(chatId, text, subscribers);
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
// F5-3 (PR2-1): assemble the runtime singletons into ctx now that every construction above
// exists. Nothing fires before this line (both ctors store deps only; first callbacks need a
// connection), and everything after reads ctx.runtime.* at fire/use time.
ctx.runtime = { server, wss, voiceWss, workingTracker, sharedChatWatches, chatSockets, viewMetrics, watchConversations, fanoutStringifyMs };
function broadcastSchedules(): void {
	const payload = JSON.stringify(schedulesPayload());
	for (const client of ctx.runtime.wss.clients) if (client.readyState === client.OPEN) client.send(payload);
}
// Drops every schedule for the given chats (BUG-07): a deleted/hidden chat's schedules must not keep
// firing (the tick submits into the hidden chat and spends tokens nobody sees). Persists + notifies.
function removeSchedulesFor(chatIds: Set<string>): void {
	if (chatIds.size === 0) return;
	const next = ctx.schedules.filter((r) => !chatIds.has(r.chatId));
	if (next.length === ctx.schedules.length) return;
	ctx.schedules = next;
	saveSchedules(config.dataDir, ctx.schedules);
	broadcastSchedules();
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
		const fires = dueFires(ctx.schedules, now);
		if (fires.length === 0) return;
		for (const f of fires) {
			const outcome = await submitSchedulePrompt(f.schedule, fireRequestId(f.schedule.id, f.occurrence));
			const rec = ctx.schedules.find((r) => r.id === f.schedule.id);
			if (rec) {
				rec.nextRunAt = f.nextRunAt;
				rec.lastRunAt = now;
				rec.lastOutcome = outcome;
			}
		}
		saveSchedules(config.dataDir, ctx.schedules);
		broadcastSchedules();
	} finally {
		scheduleTickRunning = false;
	}
}
function viewQueuedMessages(conv: Conversation, docs: Record<string, unknown> | undefined) {
	const queued = queuedMessages(docs, explicitStops.isStopped(conv.id));
	if (explicitStops.isStopped(conv.id) && parkedReporters.get(String(conv.id)) === true && !queued.some((q) => q.delegateReport)) {
		queued.push({ text: "Subagent response held — deliver it when ready", kind: "steer", delegateReport: true, held: true });
	}
	return queued;
}
// Shared view payload for the streaming watch callback and the initial openChat payload (Arch C C2).
function buildViewPayload(conv: Conversation, value: ConversationWatch["value"], eff: ChatSettings, statsFor: (view: { docs?: Record<string, unknown>; entries?: readonly StatsEntry[] }) => ReturnType<typeof chatStats>, seq = 0): ViewMessage {
	return { type: "view", view: { entries: value.entries, before: value.before }, conversationId: conv.id, seq, notice: failureNotice(value.docs, latestTurnLimitCheck(value.entries)), working: workingLabel(value.docs), workingDetail: workingToolDetail(value.docs, value.entries), live: livePartial(value.docs), review: reviews.get(conv.id), keepGoing: keepGoing.get(conv.id), billionContext: billionContext.configFor(conv.id), delegates: delegates.isOn(conv.id), internet: internetState(conv.id), thinking: { level: thinking.get(conv.id), global: eff.thinkingLevel ?? "off" }, model: modelPayloadFor(conv.id, eff), questions: pendingQuestions(value.docs), queued: viewQueuedMessages(conv, value.docs), pushes: pendingPushes(value.docs), subagents: runningSubagents(value.docs), delegateCounts: delegateCounts(), stats: statsFor(value) };
}
wss.on("connection", async (socket: WebSocket, req: import("node:http").IncomingMessage) => {
	let active: Conversation = root;
	let joined: string | undefined;
	const send = (payload: ServerMessage) => {
		if (socket.readyState !== socket.OPEN) return;
		const stringifyStartedAt = performance.now();
		const text = JSON.stringify(payload);
		const stringifyMs = performance.now() - stringifyStartedAt;
		if (payload.type === "view") {
			viewMetrics.recordSent(String(payload.conversationId), Buffer.byteLength(text), stringifyMs);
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
		liveConversations.set(Number(conv.id), conv);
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
		// Initial view: resend the last broadcast full payload verbatim when one exists — it is
		// the exact baseline snapshot (entries AND settings; buildViewPayload reads settings
		// live from the settings maps, not from the watch value) at the current broadcast seq,
		// so the next patch applies cleanly. A fresh getValue() build can be ahead of that
		// baseline by a coalesce-pending tail, and a settings flip-back before the next flush
		// would strand this socket's panel (branch review). With no broadcast yet, build
		// fresh from the shared entry's current value through the send closure above.
		const freshValue = entry.getValue();
		const patchState = viewPatchStates.get(joined);
		const lastFull = viewPatchLastFull.get(joined);
		let payload: ViewMessage;
		if (lastFull !== undefined && patchState !== undefined && lastFull.seq === patchState.seq) {
			payload = lastFull;
		} else {
			const buildStartedAt = performance.now();
			payload = buildViewPayload(conv, freshValue, settingsFor(conv.id), statsForConversation(conv), patchState?.seq ?? 0);
			viewMetrics.recordBuild(String(conv.id), performance.now() - buildStartedAt, freshValue.entries.length);
		}
		send(payload);
		viewPatchBaselines.set(socket, payload.seq);
		void drainStrandedQueued(conv, freshValue.docs);
		// modelInstructions is what the resolved agent sends to the model (rules, then the chat's text).
		const agent = await conv.agent(context);
		send({ type: "open", conversationId: conv.id, title: titles[String(conv.id)] ?? (conv.id === root.id ? "Main chat" : "Chat"), instructions: chatInstructions[String(conv.id)] ?? "", modelInstructions: agent.instructions ?? "", folder: folderOf(conv.id), folderNotice: ctx.pendingFolderNotice ?? null, pushAllow: pushAllowState(conv.id), subagent: subagentParents[String(conv.id)] ?? null });
		// The start-up folder-migration notice goes out once, with the first open reply.
		ctx.pendingFolderNotice = undefined;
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
	const reauthRefusal = (what: string): ServerMessage => ({ type: "result", ok: false, reauth: true, error: `Enter the app token again to ${what}.` });
	// folders: every known chat folder, and any folder that still holds a grant, so it can be revoked.
	const secretsReply = (): ServerMessage => {
		const grants = loadGrants(config.dataDir);
		const folders = [...new Set([...knownFolders(), ...Object.keys(grants).filter((k) => k !== "")])];
		return { type: "secrets", available: true, names: secretStore.list().filter((s) => !(PROVIDER_SECRET_NAMES as readonly string[]).includes(s.name) && !isCustomProviderSecretName(s.name) && !s.name.startsWith("search_")), reauthed: isReauthed(reauthAt, Date.now()), reauthLeftMs: isReauthed(reauthAt, Date.now()) ? REAUTH_WINDOW_MS - (Date.now() - (reauthAt ?? 0)) : 0, folders, grants, githubRepos: listPairings(loadGithubRepos(config.dataDir)) };
	};

	// Arch F PR2-2: per-connection session facade for the routed chat-core handlers
	// (src/ws/handlers-chat.ts via src/ws/router.ts). `active` is a getter over the closure
	// let above (openChat assigns it; no handler assigns it directly, so no setter).
	const session: WsSession = {
		send,
		get active() {
			return active;
		},
		openChat,
		resyncView() {
			if (joined === undefined) return;
			const entry = sharedChatWatches.get(joined);
			const conv = watchConversations.get(joined);
			if (entry === undefined || conv === undefined) {
				// Cannot rebuild a consistent snapshot: drop the patch baseline so the next flush
				// goes out as a full view and the stale client recovers then (E2 review).
				fanout.dropBaseline(joined);
				return;
			}
			const snapshot = fanout.resyncSnapshot(joined);
			if (snapshot === null) {
				fanout.dropBaseline(joined);
				return;
			}
			try {
				send(snapshot.payload);
			} catch {
				fanout.dropBaseline(joined);
				return;
			}
			viewPatchBaselines.set(socket, snapshot.payload.seq);
			if (snapshot.value !== undefined) void drainStrandedQueued(conv, snapshot.value.docs);
		},
		currentDocs,
		applyChat,
		chatList,
		stampActivity,
		folderOf,
		buildId: BUILD_ID,
		makeFolder,
		ensureAgentsFile,
		refreshFolder,
		removeSchedulesFor,
		broadcastSchedules,
		submitSchedulePrompt,
		applyToAll,
		applyFolder,
		settingsPayload,
		schedulesPayload,
		providerOfMsg,
		reauthed: () => isReauthed(reauthAt, Date.now()),
		refusal: reauthRefusal,
		settingsFor,
		modelPayloadFor,
		chatRows,
		workspaceReply,
		chatUsesFolder,
		readAgents,
		writeAgents,
		deleteFolderOnRunner,
		renameFolderOnRunner,
		broadcastPushAllow,
		authPayload,
		voiceMessage,
		effectiveFolderOf,
		pushAllowState,
		setFolderPushAllow,
		broadcastToChat,
		publicError,
		secretsReply,
		limitReauth: () => reauthLimiter.begin(clientKey(req)),
		succeededReauth: () => reauthLimiter.succeeded(clientKey(req)),
		markReauthed: () => {
			reauthAt = Date.now();
		},
		portalReply,
		auditPortal,
		mcpReply,
		mcpPath,
	};

	// Arch F PR2-6: dispatch (parse, table lookup, unknown fallthrough, error mapping)
	// lives in src/ws/router.ts dispatchWsMessage; handleMessage keeps the queue seam
	// so per-socket arrival order (BUG-10) is unchanged.
	const handleMessage = async (raw: unknown) => dispatchWsMessage(ctx, session, raw);
	// Messages run strictly in arrival order (BUG-10): openChat awaits between releasing the old shared
	// subscription and acquiring the new one, so interleaved open/new/fork messages on one socket could leak watches or leave
	// `active` pointing at a chat other than the watched one. Serializing the whole handler keeps each
	// switch atomic with respect to this socket's other messages.
	let messageQueue: Promise<void> = Promise.resolve();
	socket.on("message", (raw) => {
		messageQueue = messageQueue.then(() => handleMessage(raw)).catch((error) => send({ type: "result", ok: false, error: publicError(error) }));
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
		keepGoing.clearVoiceHoldForOwner(socket);
		try {
			if (joined !== undefined) await sharedChatWatches.release(joined, socket);
		} catch (error) {
			console.error("watch stop failed:", error);
		}
	});
});

ctx.runtime.server.listen(config.port, config.host, () => {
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
async function portalReply(reauthed: boolean): Promise<ServerMessage> {
	const connected = mcp.list().some((s) => s.name === PORTAL_SERVER && s.state === "ready");
	const configured = portalStore.configured;
	return { type: "portal", configured, reauthed, ...(await portalStore.status(connected)) };
}

// Audit of changes to remote access: names, hosts and fingerprints only, never key material.
function auditPortal(dataDir: string, entry: Record<string, unknown>): void {
	appendFileSync(join(dataDir, "portal-audit.log"), JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
}

function mcpReply(): ServerMessage {
	const { entries, errors } = readMcpConfig(mcpPath);
	// configs lets the browser pre-fill the edit form. It includes headers and env, which are the user's own values.
	const configs = Object.fromEntries(entries.map((e) => [e.name, e.config]));
	return { type: "mcp", servers: mcp.list(), configs, configErrors: errors };
}

// Shutdown: stop accepting connections, close open sockets, then close the harness. Forced exit after 10 s.
const shutdown = async () => {
	const force = setTimeout(() => process.exit(1), 10_000);
	force.unref();
	for (const client of ctx.runtime.wss.clients) client.terminate();
	for (const client of ctx.runtime.voiceWss.clients) client.terminate();
	ctx.runtime.server.close();
	await ctx.runtime.workingTracker.stopAll().catch(() => {});
	await ctx.runtime.sharedChatWatches.stopAll().catch((error) => console.error("shared chat watch stop-all failed:", error));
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

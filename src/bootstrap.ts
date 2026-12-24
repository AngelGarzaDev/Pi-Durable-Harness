// Arch F5-1 (docs/agents/PLAN.md) — pre-harness bootstrap extraction. Everything here must be fully
// constructed before server.ts calls openHarness: harness resume fires in server.ts after
// applyChat(root) (RULES-RESTART step 3), and the delegate onChildCreated wiring can run then
// too, so the closures passed to openHarness
// (folderOf/scopeOf/browserOf/registerChildFolder in server.ts) read these objects while
// openHarness is still on the stack (BUG-19). This module must never import src/server.ts.
import { readAccessToken } from "./http/auth.js";
import { BillionContextSettings } from "./extensions/billion-context/settings.js";
import { defaultFolderFor, loadChatFolders, saveChatFolders, WORKSPACE_ROOT, type ChatFolders } from "./folders/chat-folder.js";
import type { ChatStateBackend } from "./chats/chat-state-db.js";
import { sharedChatStateBackend } from "./chats/chat-state-shared.js";
import { retireChatStateLegacy } from "./chats/chat-state-retire.js";
import { readRunnerToken, type Config } from "./lib/config.js";
import { RunnerClient } from "./lib/runner-client.js";
import { recordMigrationRun, runOnceMigration } from "./startup-migrations.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ConversationIndex } from "./chats/conversation-index.js";
import { DelegateSettings } from "./extensions/delegate/settings.js";
import { migrateFolderlessChats } from "./folders/folder-migration.js";
import type { HarnessSettings, openHarness } from "./agent/harness.js";
import { KeepGoingSettings } from "./agent/keep-going-hook.js";
import { foldersToMigrate, loadAllowances, saveAllowances } from "./git/push-allowlist.js";
import { ReviewSettings } from "./agent/review.js";
import { openSecretStore } from "./secrets/secret-store.js";
import { ChatModelSettings } from "./chats/chat-model.js";
import { ChatStateStore } from "./chats/chat-state.js";
import { ExplicitStopSettings } from "./chats/explicit-stop.js";
import { createTurnLimitWatcher } from "./agent/turn-limit.js";
import { context } from "./agent/harness.js";
import { loadTitles, saveTitles, type Titles } from "./chats/chats.js";
import type { OpenedAppContext } from "./app-context.js";
import { loadChatInstructions, saveChatInstructions, type ChatInstructions } from "./chats/chat-instructions.js";
import { loadHiddenChats } from "./chats/hidden-chats.js";
import { AGENTS_HEADER, stripLegacyBlock } from "./folders/agents-md.js";
import { PortalStore } from "./secrets/portal.js";
import { VoiceClient, DEFAULT_TIMEOUT_MS } from "./integrations/voice.js";
import { TurnClient } from "./integrations/turn.js";
import { loadSavedAudioUrls, resolveAudioUrls, isTurboTtsModel } from "./integrations/audio-settings.js";
import { loadVoiceSampleMeta, VOICE_SAMPLE_NAME } from "./integrations/voice-sample.js";
import { loadVoiceChats, saveVoiceChats } from "./chats/voice-chats.js";
import { loadFolderPins } from "./folders/folder-pins.js";
import { loadChatOrder, saveChatOrder, type ChatOrder } from "./folders/chat-order.js";
import { loadSchedules, type ScheduleRecord } from "./chats/schedule.js";
import { loadChatActivity, removeChatActivity, saveChatActivity, type ChatActivity } from "./chats/chat-activity.js";
import { loadSubagentParents, removeSubagentParents, saveSubagentParents, type SubagentParents } from "./chats/subagent-parents.js";
import { ThinkingSettings } from "./chats/thinking.js";
import { loadWorkspaceConfigs, saveWorkspaceConfigs, type WorkspaceConfigs } from "./folders/workspace-config.js";

// Everything server.ts needs constructed before openHarness runs (see header). The map/record
// fields are mutated in place by the server after this returns, never reassigned, so closures
// capturing the aliases in server.ts always see the live objects.
export interface PreHarnessState {
	config: Config;
	accessToken: string;
	backend: ChatStateBackend;
	pendingFolderNotice: string | undefined;
	chatFolders: ChatFolders;
	workspaceConfigs: WorkspaceConfigs;
	subagentParents: SubagentParents;
	reviews: ReviewSettings;
	thinking: ThinkingSettings;
	keepGoing: KeepGoingSettings;
	billionContext: BillionContextSettings;
	delegates: DelegateSettings;
	explicitStops: ExplicitStopSettings;
	conversationIndex: ConversationIndex;
	contextLimitResolver: { fn?: (conversationId: number) => number | undefined };
	harnessSettings: HarnessSettings;
}

export async function bootstrapPreHarness(config: Config): Promise<PreHarnessState> {
	// Fail closed at startup: the encrypted secret store is mandatory, so open/validate it before anything
	// else starts (and long before listening). A missing, unreadable, empty or non-64-hex master key throws
	// here and the process exits non-zero; openHarness opens the store again on its startup path.
	openSecretStore(config.dataDir, config.masterKeyFile);
	const accessToken = readAccessToken(config.tokenFile);
	// Chat folders and workspace configs are loaded here, before openHarness (BUG-19): the harness closures
	// passed in below (folder/scope/internet/delegate) read them, and resumed chats in server.ts (after applyChat(root)) can
	// run tools at startup, so they must not be in the temporal dead zone at that point.
	// Arch B3b/B4c: open (and migrate) the shared chat-state backend before any settings class is
	// constructed AND before migrateFolderlessChats below (Option B ordering) — migrateChatState must
	// run before any DB write (load-bearing), folder-migration then persists its final folder map
	// through this backend, and a corrupt DB throws here so startup fails loud instead of serving
	// garbage per-chat state.
	const backend = sharedChatStateBackend(config.dataDir);
	recordMigrationRun(config.dataDir, "chat-state-backend");
	// Phase 3 start-up migration, before the folder load below (BUG-19): every chat gets a real folder
	// (folderless chats become chat-<id>), per-chat internet overrides fold into folder settings, and legacy
	// root secret grants are redistributed. Its one-time notice is sent once, with the first open reply.
	const folderMigration = migrateFolderlessChats({ workspaceRoot: WORKSPACE_ROOT, dataDir: config.dataDir, backend });
	recordMigrationRun(config.dataDir, "folderless-chats");
	// Arch B6: retire legacy chat-state files once, env-gated (see below),
	// after folder-migration (which raw-reads chat-folders.json) and before the folder load.
	// Called unconditionally every boot: retire returns "off" when disabled, and the
	// resume-after-crash path (retired meta present) must run even with the flag unset.
	const result = retireChatStateLegacy(config.dataDir, backend, { enabled: process.env.PDW_RETIRE_CHAT_STATE_LEGACY === "1" });
	if (result.status !== "off") {
		recordMigrationRun(config.dataDir, "chat-state-retire");
		console.log(`chat-state-retire: ${result.status}`, result.reasons ?? "");
	}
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
			const runnerClient = new RunnerClient({ baseUrl: config.runnerUrl, token: readRunnerToken(config.runnerTokenFile) });
			let adopted = false;
			for (let attempt = 1; attempt <= 2 && !adopted; attempt++) {
				try {
					const r = await runnerClient.request("/v1/folder/adopt-private-all", {
						method: "POST",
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
	// the legacy file. Runs here, before openHarness, with the folders already loaded above (the inline
	// folderOf equivalent below; chats the migration assigned keep their new folder). One-time: new grants write
	// the folder setting only, and the harness still ORs any legacy entry that somehow remains (push-allowlist.ts).
	{
		const legacy = loadAllowances(config.dataDir);
		const folders = foldersToMigrate(legacy, (id) => chatFolders[String(id)] ?? defaultFolderFor(id));
		if (folders.length > 0) {
			for (const folder of folders) workspaceConfigs[folder] = { ...workspaceConfigs[folder], pushWithoutAsking: true };
			let saved = true;
			try {
				saveWorkspaceConfigs(config.dataDir, workspaceConfigs);
			} catch (error) {
				// Corrupt workspace-config.json: keep the legacy file (the harness still ORs legacy
				// entries) and retry the migration on a later startup once the file is repaired.
				saved = false;
				console.error("push-allow migration: folder settings not saved (legacy allowances kept):", error);
			}
			if (saved) {
				saveAllowances(config.dataDir, {});
				recordMigrationRun(config.dataDir, "push-allow-legacy");
				console.log(`push-allow: migrated ${Object.keys(legacy).length} per-chat allowance(s) to ${folders.length} folder setting(s)`);
			}
		}
	}
	// Delegate child -> {role,parentId} for the child-chat banner (Card 4E). Loaded before openHarness
	// (like chatFolders, BUG-19) because the child-created closure below can run while
	// server.ts resumes chats after applyChat(root); the role is the spawn spec's agent, recorded alongside the folder registration.
	const subagentParents: SubagentParents = loadSubagentParents(config.dataDir, backend);
	const reviews = new ReviewSettings(config.dataDir, backend);
	const thinking = new ThinkingSettings(config.dataDir, backend);
	const keepGoing = new KeepGoingSettings(config.dataDir, backend);
	const billionContext = new BillionContextSettings(config.dataDir, backend);
	const delegates = new DelegateSettings(config.dataDir, backend);
	// Bug E follow-up: explicit-stop markers are constructed pre-harness (like the settings above)
	// so the delegate reporter gate exists before harness.resume() can run reporter phases (BUG-19 TDZ)
	// and server.ts re-aliases this same instance post-harness.
	const explicitStops = new ExplicitStopSettings(config.dataDir, backend);
	// Conversation index (Arch C C1): filled once at the startup-prune site below and kept
	// current at the creation seams, so chatList() never rescans the harness. Declared BEFORE
	// openHarness like the settings above, because the registerChildFolder closure can fire
	// while server.ts resumes chats after applyChat(root) (TDZ otherwise). Fill replaces its contents wholesale.
	const conversationIndex = new ConversationIndex();
	const contextLimitResolver: PreHarnessState['contextLimitResolver'] = {};
	const harnessSettings: HarnessSettings = { reviews, thinking, keepGoing, billionContext, delegates, explicitStops };
	return { config, accessToken, backend, pendingFolderNotice, chatFolders, workspaceConfigs, subagentParents, reviews, thinking, keepGoing, billionContext, delegates, explicitStops, conversationIndex, contextLimitResolver, harnessSettings };
}

type OpenedHarness = Awaited<ReturnType<typeof openHarness>>;

// Everything server.ts needs constructed after openHarness returns (Arch F5-2): the post-harness
// stores and loads, in the order they ran inline in server.ts. The startup prune +
// conversationIndex.fillFromRecords scan stays server-side (after ctx assembly and applyChat(root),
// fail-open) and is deliberately NOT here. settings/schedules/voice/voiceChats/folderPins are
// reassigned at runtime, so server.ts must read/write them via ctx.<field>, never alias them.
export interface PostHarnessState {
	explicitStops: ExplicitStopSettings;
	chatModels: ChatModelSettings;
	chatState: ChatStateStore;
	watchTurnLimit: ReturnType<typeof createTurnLimitWatcher>;
	settings: OpenedHarness["settings"];
	voice: VoiceClient;
	turn: TurnClient;
	portalStore: PortalStore;
	titles: Titles;
	chatInstructions: ChatInstructions;
	hiddenChats: Set<string>;
	schedules: ScheduleRecord[];
	voiceChats: Record<string, string>;
	folderPins: string[];
	chatOrder: ChatOrder;
	chatActivity: ChatActivity;
}

// Voice is off unless audio server addresses are set (GUI settings, or the AUDIO_TTS_URL/AUDIO_STT_URL/AUDIO_URL
// env defaults). Audio is handled here, never by the runner, and is not stored. The client is rebuilt when the
// GUI settings change.
export function audioUrlsNow(config: Config) {
	return resolveAudioUrls(loadSavedAudioUrls(config.dataDir), { ttsUrl: config.audioTtsUrl, sttUrl: config.audioSttUrl, legacyUrl: config.audioUrl, ttsEmotion: config.audioTtsEmotion, ttsModel: config.audioTtsModel });
}

export function makeVoice(config: Config): VoiceClient {
	const urls = audioUrlsNow(config);
	// The cloned voice is named only for a non-default model with an enrolled sample: the default turbo
	// server rejects a voice field, and an unenrolled sample must not be promised to the speech server.
	const sampleMeta = !isTurboTtsModel(urls.ttsModel) ? loadVoiceSampleMeta(config.dataDir) : null;
	const ttsVoice = sampleMeta?.enrolled ? VOICE_SAMPLE_NAME : undefined;
	return new VoiceClient({ ttsBaseUrl: urls.ttsUrl, sttBaseUrl: urls.sttUrl, sttModel: config.audioSttModel, ttsModel: urls.ttsModel, ttsVoice, timeoutMs: DEFAULT_TIMEOUT_MS });
}

export function makeTurn(config: Config): TurnClient {
	return new TurnClient({ baseUrl: config.turnServiceUrl });
}

export async function bootstrapPostHarness(pre: PreHarnessState, opened: OpenedHarness): Promise<PostHarnessState> {
	const { config, backend, reviews, thinking, keepGoing, billionContext, delegates } = pre;
	const { models, secretStore, settings } = opened;
	// Bug E: explicit-stop markers (set on Stop, gate the stranded drain, cleared after a successful
	// admission). Constructed pre-harness so the delegate reporter can read them from the first
	// resumed phase; this is the same instance, backed by the shared chat-state backend.
	const explicitStops = pre.explicitStops;
	// Per-chat model overrides (chat-state backend kind "chatModels"). Server-only — the harness never reads them;
	// settingsFor overlays the chat's entry on its folder>global settings before applySettings.
	const chatModels = new ChatModelSettings(config.dataDir, backend);
	const chatState = new ChatStateStore(chatModels, thinking, reviews, keepGoing, billionContext, delegates, explicitStops, backend);
	// Turn-limit resumes: watches submissions and resumes a run that stopped at Max tool rounds when keep-going
	// is on and the progress check passes (src/agent/turn-limit.ts). The voice path keeps its own wait and notice.
	const watchTurnLimit = createTurnLimitWatcher({ context, keepGoing, reviews, models });
	const voice = makeVoice(config);
	const turn = makeTurn(config);
	const portalStore = new PortalStore(config.dataDir, secretStore);
	// One-time import from the old portal volumes when mounted read-only at those paths during the upgrade
	// release; no-op otherwise (already imported, or neither source file is present).
	const portalImported = runOnceMigration(config.dataDir, "portal-import-legacy", () => portalStore.importLegacy("/portal-state", "/portal-legacy"),
		// importLegacy writes its ssh/imported.json marker only on a completed import; the
		// no-sources and corrupt-local-hosts abort paths write none and must stay retryable.
		() => existsSync(join(config.dataDir, "ssh", "imported.json")));
	if (portalImported) {
		console.log(`portal import: key=${portalImported.keyImported} hosts added=${portalImported.addedHosts.length} skipped=${portalImported.skippedHosts.length}`);
		for (const warning of portalImported.warnings) console.log(`portal import warning: ${warning}`);
	}
	// The root chat is configured at startup without its own instructions, so apply them here if it has any.
	const titles: Titles = loadTitles(config.dataDir, backend);
	const chatInstructions: ChatInstructions = loadChatInstructions(config.dataDir, backend);
	// Deleted chats are hidden from the sidebar; their stored history is kept (see src/chats/hidden-chats.ts).
	const hiddenChats = loadHiddenChats(config.dataDir, backend);
	// Scheduled and recurring events (PLAN SE1): persisted rows; the tick below submits due prompts into their chats.
	const schedules: ScheduleRecord[] = loadSchedules(config.dataDir);
	// Old copies of AGENTS.md in chat boxes (step 3) are removed; the file is read again for every request instead.
	for (const key of Object.keys(chatInstructions)) {
		if (!chatInstructions[key]!.includes(AGENTS_HEADER)) continue;
		const stripped = stripLegacyBlock(chatInstructions[key]!);
		if (stripped) chatInstructions[key] = stripped;
		else delete chatInstructions[key];
		saveChatInstructions(config.dataDir, chatInstructions, backend);
	}
	// One voice chat per folder, for the OpenAI-compatible API (chat-state backend kind "voiceChats").
	const voiceChats: Record<string, string> = loadVoiceChats(config.dataDir, backend);
	const folderPins: string[] = loadFolderPins(config.dataDir);
	const chatOrder: ChatOrder = loadChatOrder(config.dataDir);
	// Card 4D: per-chat last-activity stamps (chatList updatedAt), stamped on submit/fork/new and on
	// the working->idle edge, saved debounced (trailing ~1s) so a burst of stamps is one write.
	const chatActivity: ChatActivity = loadChatActivity(config.dataDir, backend);
	return { explicitStops, chatModels, chatState, watchTurnLimit, settings, voice, turn, portalStore, titles, chatInstructions, hiddenChats, schedules, voiceChats, folderPins, chatOrder, chatActivity };
}

// Bug H: drop the given chats' entries from the per-chat maps at delete time (chat delete +
// folder delete), key-only: a surviving child keeps the entry that points at a soft-hidden
// parent (see removeSubagentParents). Arch B5a: titles, chatInstructions, chatFolders and
// voiceChats (by value) go too, so no later whole-map save can resurrect a deleted chat.
// Saves immediately, only for a map that changed, each in its own try/catch so a save failure
// can never fail the delete; even then every pending whole-map save persists these same pruned
// in-memory maps, so a removed id cannot resurrect.
// Arch F5-2: moved here from server.ts as a ctx-parameterized export (body unchanged) so the
// delete path is unit-testable with a fake ctx, without booting the server.
export function pruneChatMapsFor(ctx: OpenedAppContext, chatIds: Set<string>): void {
	const { config, backend, conversationIndex, chatState, chatActivity, subagentParents, titles, chatInstructions, chatFolders, voiceChats, chatOrder } = ctx;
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
	// Manual chat order (PLAN CHAT-REORDER): scan every folder list (chatFolders for a deleted id is
	// already gone above, so it cannot locate the lists). A list that empties loses its folder key.
	let chatOrderChanged = false;
	if (chatOrder) {
		for (const [orderFolder, ids] of Object.entries(chatOrder)) {
			const kept = ids.filter((id) => !chatIds.has(String(id)));
			if (kept.length === ids.length) continue;
			chatOrderChanged = true;
			if (kept.length > 0) chatOrder[orderFolder] = kept;
			else delete chatOrder[orderFolder];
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
	if (chatOrderChanged && chatOrder) {
		try {
			saveChatOrder(config.dataDir, chatOrder);
		} catch (error) {
			console.error("chat order save failed:", error);
		}
	}
}

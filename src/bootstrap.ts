// Arch F5-1 (docs/PLAN.md) — pre-harness bootstrap extraction. Everything here must be fully
// constructed before server.ts calls openHarness: harness.resume() fires DURING openHarness, and
// the delegate onChildCreated wiring can run then too, so the closures passed to openHarness
// (folderOf/scopeOf/browserOf/registerChildFolder in server.ts) read these objects while
// openHarness is still on the stack (BUG-19). This module must never import src/server.ts.
import { readAccessToken } from "./auth.js";
import { BillionContextSettings } from "./billion-context/settings.js";
import { defaultFolderFor, loadChatFolders, WORKSPACE_ROOT, type ChatFolders } from "./chat-folder.js";
import type { ChatStateBackend } from "./chat-state-db.js";
import { sharedChatStateBackend } from "./chat-state-shared.js";
import { retireChatStateLegacy } from "./chat-state-retire.js";
import { CodemodeNarrowedSettings } from "./codemode-narrowed.js";
import { readRunnerToken, type Config } from "./config.js";
import { ConversationIndex } from "./conversation-index.js";
import { DelegateSettings } from "./delegate/settings.js";
import { migrateFolderlessChats } from "./folder-migration.js";
import type { HarnessSettings } from "./harness.js";
import { KeepGoingSettings } from "./keep-going-hook.js";
import { foldersToMigrate, loadAllowances, saveAllowances } from "./push-allowlist.js";
import { ReviewSettings } from "./review.js";
import { openSecretStore } from "./secret-store.js";
import { loadSubagentParents, type SubagentParents } from "./subagent-parents.js";
import { ThinkingSettings } from "./thinking.js";
import { loadWorkspaceConfigs, saveWorkspaceConfigs, type WorkspaceConfigs } from "./workspace-config.js";

// Everything server.ts needs constructed before openHarness runs (see header). The map/record
// fields are mutated in place by the server after this returns, never reassigned, so closures
// capturing the aliases in server.ts always see the live objects.
export interface PreHarnessState {
	accessToken: string;
	backend: ChatStateBackend;
	pendingFolderNotice: string | undefined;
	chatFolders: ChatFolders;
	workspaceConfigs: WorkspaceConfigs;
	subagentParents: SubagentParents;
	narrowed: CodemodeNarrowedSettings;
	reviews: ReviewSettings;
	thinking: ThinkingSettings;
	keepGoing: KeepGoingSettings;
	billionContext: BillionContextSettings;
	delegates: DelegateSettings;
	conversationIndex: ConversationIndex;
	harnessSettings: HarnessSettings;
}

export async function bootstrapPreHarness(config: Config): Promise<PreHarnessState> {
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
	// the legacy file. Runs here, before openHarness, with the folders already loaded above (the inline
	// folderOf equivalent below; chats the migration assigned keep their new folder). One-time: new grants write
	// the folder setting only, and the harness still ORs any legacy entry that somehow remains (push-allowlist.ts).
	{
		const legacy = loadAllowances(config.dataDir);
		const folders = foldersToMigrate(legacy, (id) => chatFolders[String(id)] ?? defaultFolderFor(id));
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
	const harnessSettings: HarnessSettings = { reviews, thinking, keepGoing, billionContext, delegates };
	return { accessToken, backend, pendingFolderNotice, chatFolders, workspaceConfigs, subagentParents, narrowed, reviews, thinking, keepGoing, billionContext, delegates, conversationIndex, harnessSettings };
}

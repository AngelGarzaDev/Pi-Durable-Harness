import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { clampThinkingLevel, createModels, getSupportedThinkingLevels, type Provider } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { metaProvider } from "@earendil-works/pi-ai/providers/meta";
import { createRegistry, defineExtension, Harness, type Conversation, type ToolRegistration } from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { CODEMODE_TOOL_NAME, createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { RemoteExecutionEnv } from "../lib/remote-env.js";
import type { ConfineScope } from "../../shared/confine.js";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { Config } from "../lib/config.js";
import { composeInstructions } from "../chats/chat-instructions.js";
import { SPOKEN_RULE } from "../voice/spoken-rule.js";
import { messageThreadsEnabled, withMessageThreadsSetting, withToolChangeThinkingGuard } from "./message-threads.js";
import { WORKSPACE_ROOT } from "../folders/chat-folder.js";
import { checkSettings, compactionFor, defaultSettings, isThinkingLevel, loadGitRemote, loadSettings, migrateLegacyDefaultContextLimit, providerOf, PROVIDER_IDS, registeredCustomProviderIdsList, type ChatSettings, type ModelInfo } from "../chats/settings.js";
import { egressAllowFilePath, writeEgressAllowFile } from "../lib/egress-allow-file.js";
import { parseAllowCidrs } from "../../shared/egress-allow.js";
import { CustomProviderStore, compileCustomProvider } from "../providers/custom-providers.js";
import { readApiKey, readOptionalApiKey, readOptionalKey, readRunnerToken } from "../lib/config.js";
import { ReviewSettings, reviewExtension } from "./review.js";
import { ThinkingSettings } from "../chats/thinking.js";
import { KeepGoingSettings, keepGoingExtension } from "./keep-going-hook.js";
import { providerRequestLogExtension } from "../extensions/provider-request-log/extension.js";
import { KEEP_GOING_PROMPT } from "./keep-going.js";
import { BillionContextSettings } from "../extensions/billion-context/settings.js";
import { billionContextExtension, billionContextOffStub, makeEnforcementRegistry } from "../extensions/billion-context/extension.js";
import { ACP_RULE_TOOL_NAME, ACP_STATUS_TOOL_NAME, COMPRESS_TOOL_NAME, DECOMPRESS_TOOL_NAME } from "../extensions/billion-context/tools.js";
import { RETRIEVE_TOOL_NAME, SEARCH_TOOL_NAME } from "../extensions/billion-context/search.js";
import { DelegateSettings } from "../extensions/delegate/settings.js";
import { ExplicitStopSettings } from "../chats/explicit-stop.js";
import { delegateExtensionFromBundle, delegateOffStub } from "../extensions/delegate/extension.js";
import { delegateBudgetExtension, delegateBudgetOffStub } from "../extensions/delegate/budget.js";
import { createDelegateTools, DELEGATE_CANCEL_TOOL_NAME, DELEGATE_CONTINUE_TOOL_NAME, DELEGATE_TOOL_NAME, DELEGATE_WAIT_TOOL_NAME, selectionForChild } from "../extensions/delegate/tool.js";
import { ASK_TOOL, askExtension } from "./ask.js";
import { browserExtension, browserStub } from "../integrations/browser.js";
import { FileCredentialStore, LayeredCredentialStore } from "../secrets/credentials.js";
import { openSecretStore } from "../secrets/secret-store.js";
import { McpManager } from "../integrations/mcp.js";
import { fetchRemoteBundle, remoteBundleExec } from "../secrets/portal-bundle.js";
import { PortalStore } from "../secrets/portal.js";
import { webSearchServer } from "../integrations/web-search.js";
import { buildSearchConfigJson, SearchSettings, searchEnvFor } from "../integrations/search-settings.js";
import { reaServer, REA_SERVER, REA_INSTRUCTIONS } from "../integrations/rea.js";
import { androidServer, ANDROID_INSTRUCTIONS } from "../integrations/android.js";
import { GitPushService } from "../git/git-push.js";
import { loadGithubRepos } from "../git/github-repos.js";
import { githubReadExtension } from "../git/github-read.js";
import { githubOpenExtension } from "../git/github-open.js";
import { githubMergeExtension } from "../git/github-merge.js";
import { githubCloseExtension } from "../git/github-close.js";
import { hasGrantForFolder, loadGrants } from "../secrets/secret-grants.js";
import { githubPushExtension, GITHUB_PUSH_TOOL } from "../git/push-approval.js";
import { effectivePushAllowed, loadAllowances } from "../git/push-allowlist.js";
import { loadWorkspaceConfigs, mcpDisabledFor } from "../folders/workspace-config.js";

export const context = BACKGROUND_CONTEXT;

// Providers the chat can run on, in picker order. "meta" serves the Muse models (muse-ember, muse-spark);
// "openai" is the standard OpenAI API. Only Anthropic gets the message-threads/thinking wrappers (they are
// typed for anthropic-messages providers); the other two are registered as-is.
export const PROVIDERS = [
	{ id: "anthropic", label: "Anthropic" },
	{ id: "openai", label: "OpenAI" },
	{ id: "meta", label: "Meta (Muse)" },
] as const;

export interface HarnessSettings {
	reviews: ReviewSettings;
	thinking: ThinkingSettings;
	keepGoing: KeepGoingSettings;
	billionContext: BillionContextSettings;
	delegates: DelegateSettings;
	/** Bug E: explicit-stop markers, read by the delegate reporter to park reports into stopped parents. */
	explicitStops?: ExplicitStopSettings;
}

export interface OpenHarnessOptions {
	config: Config;
	folderOf: (conversationId: string) => string;
	scopeOf?: (conversationId: string) => ConfineScope | undefined;
	browserOf?: (conversationId: string) => boolean;
	registerChildFolder?: (childId: string, parentId: string, agent: string) => void;
	contextLimitOf?: (conversationId: number) => number | undefined;
	harnessSettings?: HarnessSettings;
}

/** BC-LIMIT: the extension limit lookup. The live resolver (settingsFor in server.ts) wins so a reopened or resumed chat has a limit even though applySettings never wrote the map for it; the map applySettings feeds is the fallback. Delegate children resolve to undefined and keep their no-limit behavior. */
export function contextLimitGetter(
	resolver: ((conversationId: number) => number | undefined) | undefined,
	map: Map<number, number>,
): (conversationId: number) => number | undefined {
	return (id) => resolver?.(id) ?? map.get(id);
}

// Opens the Harness over a SQLite file in the data dir. The four coding tools run in the runner container, never here.
// folderOf maps a conversation id to its chat folder ("" = workspace root). Grants are read from disk on every check.
export async function openHarness(options: OpenHarnessOptions) {
	const { config, folderOf, harnessSettings, registerChildFolder } = options;
	const scopeOf = options.scopeOf ?? (() => undefined);
	const browserOf = options.browserOf ?? (() => false);
	mkdirSync(config.dataDir, { recursive: true });
	const runnerToken = readRunnerToken(config.runnerTokenFile);
	// Provider keys live only in the encrypted store: a stored (browser-entered, migrated or imported) key
	// wins over the Docker secret file, so the secret file is optional once a stored key exists. Neither
	// key is ever logged. The store is mandatory: openSecretStore throws when the master key file is
	// missing or invalid. Startup import is once and absent-only: legacy plaintext keys in
	// credentials.json migrate first, then a Docker secret-file value fills a still-empty store slot
	// (never overwriting a stored key). The secret files themselves are host-managed and are not deleted;
	// credentials.json provider plaintext is purged by migrate()/import.
	const secretStore = openSecretStore(config.dataDir, config.masterKeyFile);
	const credentials = new LayeredCredentialStore(new FileCredentialStore(join(config.dataDir, "credentials.json")), secretStore);
	const searchSettings = new SearchSettings(config.dataDir);
	const secretKey = readOptionalApiKey(config.apiKeyFile);
	const openaiSecretKey = readOptionalKey(config.openaiApiKeyFile);
	const metaSecretKey = readOptionalKey(config.metaApiKeyFile);
	await credentials.migrate();
	const importedSecretKeys = await credentials.importSecretFileKeys({ anthropic: secretKey, openai: openaiSecretKey, meta: metaSecretKey });
	if (importedSecretKeys.length > 0) console.log(`credentials: imported ${importedSecretKeys.length} provider key(s) from Docker secret files into the encrypted store`);
	// pi-ai's providers read their keys from the environment; they stay in this process only.
	if (secretKey) process.env.ANTHROPIC_API_KEY = secretKey;
	if (openaiSecretKey) process.env.OPENAI_API_KEY = openaiSecretKey;
	if (metaSecretKey) process.env.META_API_KEY = metaSecretKey;
	const models = createModels({ credentials });
	models.setProvider(withToolChangeThinkingGuard(withMessageThreadsSetting(anthropicProvider(), messageThreadsEnabled())));
	models.setProvider(openaiProvider());
	models.setProvider(metaProvider());
	// Custom OpenAI-compatible providers (PLAN PROV1) register at startup from providers.json;
	// a configured custom provider also satisfies the at-least-one-key check below.
	const customProviders = new CustomProviderStore(config.dataDir);
	for (const def of customProviders.list()) models.setProvider(compileCustomProvider(def));
	// At least one provider needs a key (Docker secret or browser-entered). With none, keep the old clear error.
	const anyKey = secretKey || openaiSecretKey || metaSecretKey || (await credentials.read("anthropic")) || (await credentials.read("openai")) || (await credentials.read("meta")) || customProviders.list().length > 0;
	if (!anyKey) readApiKey(config.apiKeyFile); // throws with a clear message
	const storage = await openNodeSqliteStorage(join(config.dataDir, "session.sqlite"));
	const registry = createRegistry();
	registry.install(createCodingTools());
	// tool_search: lets the model load "deferred" MCP tools on demand (see src/integrations/mcp.ts). Loaded tools persist
	// across applySettings re-applies because configure() there never sets modelTools (omitted = no change).
	registry.install(createToolSearchExtension());
	// codemode: one sandbox singleton for the whole process (decision D6), closed by the server before
	// harness.close(). Installed for all chats but removed by applySettings unless the chat's folder
	// switches codemode on; models:false keeps the paid models.* globals out of scripts (D2).
	const codemodeSandbox = new CodemodeSandbox();
	registry.install(createCodemodeExtension({ sandbox: codemodeSandbox, models: false }));
	// Answer review: installed for all chats, but it only acts in chats that have it switched on (reviews.json).
	// Keep-going settings are created first and handed to the review extension: onYield is first-result-wins, so
	// a review PASS must apply the keep-going decision itself or keep-going would silently never run in those chats.
	const reviews = harnessSettings?.reviews ?? new ReviewSettings(config.dataDir);
	const thinking = harnessSettings?.thinking ?? new ThinkingSettings(config.dataDir);
	// Keep-going loop: per chat (settings.json "keepGoing"), on by default for 1 extra round.
	const keepGoing = harnessSettings?.keepGoing ?? new KeepGoingSettings(config.dataDir);
	registry.install(reviewExtension(reviews, keepGoing));
	registry.install(keepGoingExtension(keepGoing));
	// Provider-request logging: one server log line per chat on outgoing-request shape change
	// (and on anomalies), so text-only stops are attributable after the fact. Payload untouched.
	registry.install(providerRequestLogExtension());
	// billion-context folding: installed for all chats, default on; a chat switches it off (settings.json "billionContext").
	const billionContext = harnessSettings?.billionContext ?? new BillionContextSettings(config.dataDir);
	// Each chat's context limit, set by applySettings; the automatic nudge reads it (src/billion-context/nudge.ts).
	const contextLimits = new Map<number, number>();
	// TOOL-LOSS Cards 2-3: shared enforcement registry (locked state for the notice/unlock).
	const enforcement = makeEnforcementRegistry();
	const liveConversations = new Map<number, Conversation>();
	registry.install(
		billionContextExtension({
			contextLimit: contextLimitGetter(options.contextLimitOf, contextLimits),
			enforcement,
			protection: (id) => billionContext.configFor(id),
			onEnforceFallback: async (id, context) => {
				const conv = liveConversations.get(id);
				if (!conv) return false;
				await conv.compact("Context-enforcement fallback: the chat is near its token limit and folding attempts were exhausted. Summarize older ranges so the conversation continues under the limit; preserve user instructions verbatim, decisions, ids, paths, error strings and open threads.", context);
				return true;
			},
		}),
	);
	// ask_user: the model asks the person a question; the browser answers (see src/agent/ask.ts).
	registry.install(askExtension());
	// browser: drives Chromium in the runner (see src/integrations/browser.ts). Installed for all chats but removed by
	// applySettings unless the chat's folder has Browser and Orchestrator on; browserOf is the per-chat check too.
	registry.install(browserExtension({ runnerUrl: config.runnerUrl, runnerToken, enabled: browserOf, scopeOf }));
	// github_push: the app pushes main after the person approves (see src/git/push-approval.ts). The token stays in the app.
	const githubPush = new GitPushService({
		dataDir: config.dataDir,
		runnerUrl: config.runnerUrl,
		runnerToken,
		remoteUrl: config.gitRemoteUrl,
		getRemoteUrl: () => loadGitRemote(config.dataDir),
		readSecret: (name) => secretStore.read(name),
		pairings: () => loadGithubRepos(config.dataDir),
		// github_push from a remote SSH checkout (src/secrets/portal-bundle.ts): the app bundles the branch on that host
		// itself over SSH (src/secrets/ssh-exec.ts via PortalStore — the key and pinned host keys never leave the app),
		// allowing the full 64MB bundle cap, far above ssh-exec's 512KB chat cap. `portalStore` is created
		// below; this closure runs only on a later push, when it exists. Unknown hosts are refused by PortalStore.
		// login:true is kept for the remote user's PATH; bundleCommandFor emits BUNDLE_START_MARKER before the
		// base64 and parseBundleResult parses only after the last marker, so profile banner is discarded.
		remoteBundle: async (host, path, branch) =>
			fetchRemoteBundle(
				remoteBundleExec((h, command, timeoutMs, maxOutputBytes) => portalStore.runExec(h, command, timeoutMs, { login: true, maxOutputBytes })),
				host,
				path,
				branch,
			),
	});
	// folderOf here is the effective folder (openHarness receives effectiveFolderOf): a folderless chat looks
	// up its private folder, so it matches the workspace-root grant via hasGrantForFolder (BUG-05).
	const granted = (conversationId: string, secretName: string) => hasGrantForFolder(loadGrants(config.dataDir), folderOf(conversationId), secretName);
	// Allow always: the folder-level setting (WorkspaceConfig.pushWithoutAsking) every chat in the folder inherits,
	// read from disk per push like the grants above; a legacy per-chat entry still counts (startup migration, push-allowlist.ts).
	const allowed = (conversationId: string) =>
		effectivePushAllowed(loadWorkspaceConfigs(config.dataDir)[folderOf(conversationId)]?.pushWithoutAsking === true, loadAllowances(config.dataDir), conversationId);
	// A remote github_push bundles on the named host via the app's own portal exec, so it must respect the same
	// folder switch that gates that host's ssh-<host> remote_exec tools (off = refused in the extension).
	const remoteAllowed = (conversationId: string, host: string) =>
		!mcpDisabledFor(loadWorkspaceConfigs(config.dataDir)[folderOf(conversationId)], [`ssh-${host}`]).includes(`ssh-${host}`);
	registry.install(githubPushExtension(githubPush, granted, folderOf, allowed, remoteAllowed));
	registry.install(githubReadExtension({ readSecret: (name) => secretStore.read(name), pairings: () => loadGithubRepos(config.dataDir), getRemoteUrl: () => loadGitRemote(config.dataDir) || config.gitRemoteUrl, granted }));
	registry.install(githubOpenExtension({ readSecret: (name) => secretStore.read(name), pairings: () => loadGithubRepos(config.dataDir), getRemoteUrl: () => loadGitRemote(config.dataDir) || config.gitRemoteUrl, granted }));
	registry.install(githubMergeExtension({ readSecret: (name) => secretStore.read(name), pairings: () => loadGithubRepos(config.dataDir), getRemoteUrl: () => loadGitRemote(config.dataDir) || config.gitRemoteUrl, granted }));
	registry.install(githubCloseExtension({ readSecret: (name) => secretStore.read(name), pairings: () => loadGithubRepos(config.dataDir), getRemoteUrl: () => loadGitRemote(config.dataDir) || config.gitRemoteUrl, granted }));
	// MCP servers from DATA_DIR/mcp.json. Failures are recorded per server (see mcp.list()), never thrown here.
	// Each configured SSH host becomes its own ssh-<host> server. Remote access is local: the key is in the
	// encrypted secret store and the host list is DATA_DIR/ssh/hosts.json, both owned by PortalStore, which
	// structurally satisfies PortalAccess (listHostNames/runExec) for the MCP manager.
	const portalStore = new PortalStore(config.dataDir, secretStore);
	const mcp = new McpManager(registry, join(config.dataDir, "mcp.json"), config.runnerUrl, runnerToken, [webSearchServer({ spawnNow: () => { const settings = searchSettings.load(); const json = buildSearchConfigJson(settings); return { env: searchEnvFor(settings, secretStore), files: json === "{}" ? undefined : { "web-search.json": json } }; } }), reaServer(), androidServer()], portalStore);
	const mcpErrors = await mcp.start();
	// billion-context delegates: installed for all chats, on by default; a chat turns it off (settings.json "delegates").
	// Children inherit this chat's folder: registerChildFolder (server) records the child id under the parent's folder (D4).
	const delegates = harnessSettings?.delegates ?? new DelegateSettings(config.dataDir);
	const explicitStops = harnessSettings?.explicitStops ?? new ExplicitStopSettings(config.dataDir);
	const delegateBundle = createDelegateTools({ onChildCreated: registerChildFolder, maxSubagents: () => delegates.maxRunning(), isStopped: (id) => explicitStops.isStopped(id), budgetFor: (id) => delegates.budgetFor(id), onChildBudget: (id, record) => delegates.recordBudget(id, record) });
	registry.install(delegateExtensionFromBundle(delegateBundle));
	// Budget reminders (DELEGATE-BUDGET): installed for all chats but removed from top-level chats in
	// applySettings and added only to delegate children by selectionForChild; record-gated besides.
	registry.install(delegateBudgetExtension({ budgetFor: (id) => delegates.budgetFor(String(id)) }));
	const harness = await Harness.open(storage, {
		models,
		registry,
		// Each conversation runs its tools in its own folder (agent cwd); the default is the workspace root.
		env: ({ cwd, conversationId }) => new RemoteExecutionEnv(config.runnerUrl, runnerToken, cwd ?? WORKSPACE_ROOT, () => scopeOf(String(conversationId))),
	}, context);
	// Saved settings win over the env default. An unusable saved setting falls back to the default.
	const saved = loadSettings(config.dataDir);
	const savedProvider = saved ? providerOf(saved) : undefined;
	const startModel = (saved ? modelInfo(models, saved.modelId, savedProvider) : undefined) ?? modelInfo(models, config.model);
	if (!startModel) throw new Error(`Model ${config.model} is not in the pi-ai catalog`);
	let settings = defaultSettings(startModel, startModel.id);
	const savedInfo = saved ? modelInfo(models, saved.modelId, savedProvider) : undefined;
	// A saved limit of exactly the old 100,000 default migrates to the model's max (the new default);
	// any other saved value is kept as the deliberate choice it is.
	if (saved && savedInfo && !checkSettings(saved, savedInfo)) settings = migrateLegacyDefaultContextLimit({ ...saved, provider: providerOf(saved) }, savedInfo);
	// LAN-GUI boot sync: when a GUI value was saved, republish it to the egress allow file so a
	// fresh or emptied volume converges back to the saved ranges at startup. Decoupled from the
	// whole-settings validity above: the saved lanAllowCidrs is used whenever it parses, even if
	// an unrelated saved field made the fallback default win (a stale file would otherwise stay
	// authoritative while the GUI shows the default). A write failure is logged; egress then boots
	// from its env default until the next successful boot sync or GUI save.
	const savedLanAllow = saved?.lanAllowCidrs;
	if (savedLanAllow !== undefined) {
		let lanAllowOk = true;
		try {
			parseAllowCidrs(savedLanAllow);
		} catch {
			lanAllowOk = false;
		}
		if (lanAllowOk) {
			const allowPath = egressAllowFilePath();
			if (allowPath) {
				try {
					writeEgressAllowFile(allowPath, savedLanAllow);
				} catch (error) {
					console.error("LAN allow file boot sync failed: " + (error instanceof Error ? error.message : String(error)));
				}
			}
		}
	}
	const root = await harness.root(context, {
		agent: { model: { provider: providerOf(settings), modelId: settings.modelId } },
	});
	await applySettings(root, models, settings, { conversations: liveConversations });
	// RULES-RESTART step 3: do not resume here. server.ts resumes only after
	// applyChat(root) has applied the real folder/chat setup, so a resumed root run
	// cannot send its first request under the bare no-options apply above.
	// The codemode funnel: the ToolRegistration objects a codemode-on chat is offered (modelTools array),
	// resolved from the registry snapshot by tool name — codemode itself plus the parked tools that must
	// stay directly reachable (ask_user, github_push, delegate/delegate_wait/delegate_cancel). No other tool
	// (coding, MCP, tool_search, ...) is offered directly; scripts reach callable tools through codemode.
	const codemodeFunnel: ToolRegistration[] = registry.snapshot().tools().filter(({ tool }) => CODEMODE_FUNNEL_NAMES.includes(tool.name)).map(({ tool }) => tool);
	const billionContextFunnel: ToolRegistration[] = registry.snapshot().tools().filter(({ tool }) => BILLION_CONTEXT_FUNNEL_NAMES.includes(tool.name)).map(({ tool }) => tool);
	// secretKeys reports raw Docker secret-file presence (the env fallback after a stored key is cleared);
	// an imported file key itself reads as a stored/"browser" key through credentials (providerStatus).
	return { harness, root, models, settings, reviews, thinking, keepGoing, billionContext, delegates, delegateCounts: delegateBundle.counts, contextLimits, enforcement, liveConversations, credentials, secretStore, searchSettings, customProviders, secretKey: secretKey !== undefined, secretKeys: { anthropic: secretKey !== undefined, openai: openaiSecretKey !== undefined, meta: metaSecretKey !== undefined }, githubPush, mcp, mcpErrors, runnerUrl: config.runnerUrl, runnerToken, codemodeSandbox, codemodeFunnel, billionContextFunnel };
}

// Chat models the browser can pick, from the pi-ai catalog. With a provider, only that provider is searched;
// without one, every registered provider is searched in order (old callers that only know a model id).
export function modelInfo(models: ReturnType<typeof createModels>, modelId: string, provider?: string): ModelInfo | undefined {
	// Builtins are searched before custom ids: on a provider-less lookup an id collision resolves to the builtin (interactive paths always pass an explicit provider).
	const search = provider ? [provider] : [...PROVIDER_IDS, ...registeredCustomProviderIdsList()];
	for (const p of search) {
		const m = models.getModel(p, modelId);
		if (m) return { id: m.id, name: m.name, contextWindow: m.contextWindow, provider: p, thinkingLevels: getSupportedThinkingLevels(m) };
	}
	return undefined;
}

export function listModels(models: ReturnType<typeof createModels>): ModelInfo[] {
	return [...PROVIDER_IDS, ...registeredCustomProviderIdsList()].flatMap((p) => models.getModels(p).map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow, provider: p, thinkingLevels: getSupportedThinkingLevels(m) })));
}

// Pushes model, compaction, instructions, folder and MCP choices to the conversation. Takes effect on the next request.
// `disabledMcp` names MCP servers to switch off for this conversation; none disabled restores the host default.
/** Names of the tools a codemode-on chat is offered directly (the codemode funnel), resolved from the
 * registry snapshot in createHarness. Everything else callable reaches the model through codemode scripts. */
export const CODEMODE_FUNNEL_NAMES = [CODEMODE_TOOL_NAME, ASK_TOOL, GITHUB_PUSH_TOOL, DELEGATE_TOOL_NAME, DELEGATE_CONTINUE_TOOL_NAME, DELEGATE_WAIT_TOOL_NAME, DELEGATE_CANCEL_TOOL_NAME];
/** Billion-context tool names, appended to the codemode funnel when folding is on so the fold tools stay
 * directly callable in codemode chats (the standing nudge instructs direct compress calls). */
export const BILLION_CONTEXT_FUNNEL_NAMES = [COMPRESS_TOOL_NAME, DECOMPRESS_TOOL_NAME, ACP_STATUS_TOOL_NAME, ACP_RULE_TOOL_NAME, SEARCH_TOOL_NAME, RETRIEVE_TOOL_NAME];

export async function applySettings(
	conversation: Conversation,
	models: ReturnType<typeof createModels>,
	s: ChatSettings,
	options: { instructions?: string; location?: string; cwd?: string; disabledMcp?: string[]; noTools?: boolean; keepGoing?: boolean; billionContext?: boolean; delegates?: boolean; child?: boolean; keepInstructions?: boolean; thinkingLevel?: string; contextLimits?: Map<number, number>; conversations?: Map<number, Conversation>; browser?: boolean; rea?: boolean; android?: boolean; codemodeFunnel?: ToolRegistration[]; billionContextFunnel?: ToolRegistration[] } = {},
) {
	const off = options.disabledMcp ?? [];
	// Codemode is the only offering mode (owner 2026-12-23): every chat with a funnel is narrowed to
	// it, except noTools (voice) chats. An empty/missing funnel treats as off (never throws) — the
	// production harness always supplies the funnel; the guard is the test-only native-offering fallback.
	const codemodeFunnel = options.codemodeFunnel ?? [];
	const codemodeOn = !options.noTools && codemodeFunnel.length > 0;
	// Folding tools join the funnel directly when folding is on (CODEMODE-FOLD): a codemode-on chat otherwise
	// offers only the production funnel, and the standing nudge instructs direct compress calls. When folding
	// is off they stay out (and the BC off-stub removes them from the enabled selection anyway).
	const bcFunnel = options.billionContext === false ? [] : (options.billionContextFunnel ?? []).filter((t) => !codemodeFunnel.some((f) => f.name === t.name));
	const effectiveFunnel = [...codemodeFunnel, ...bcFunnel];
	// noTools (voice chats): the coding tools (bash, read, write, edit) are removed as well as the MCP servers listed.
	const remove = [
		...off.map((name) => mcpStub(name)),
		...(options.noTools ? [defineExtension({ name: "coding-tools", tools: [] }), toolSearchStub()] : []),
		...(options.billionContext === false ? [billionContextOffStub()] : []),
		// Delegates are on by default; only an explicit per-chat off (options.delegates === false) removes the tool.
		...(options.delegates === false ? [delegateOffStub()] : []),
		// Budget reminders exist only inside delegate children (selectionForChild adds them there); top-level chats never get them.
		delegateBudgetOffStub(),
		// The browser tool only exists in chats whose folder switches it on (with Orchestrator); elsewhere it is removed.
		...(options.browser === true ? [] : [browserStub()]),
		// Codemode only exists in codemode-on chats; voice (noTools) chats are offered no codemode tool.
		...(codemodeOn ? [] : [codemodeStub()]),
	];
	if (options.child) {
		// CHILD-SETTINGS: a subagent keeps the role/model/limits it was spawned with. Re-applying
		// settings (global save, MCP change, folder rename, ...) only re-derives its extension
		// selection through selectionForChild (so a just-disabled MCP server/browser is still
		// removed, and delegate + keep-going stay removed) and its cwd. Instructions, model,
		// thinking, compaction, maxTurns, modelTools and contextLimits are not touched — and a
		// changed/deleted global model must not fail or rewrite a running subagent.
		await conversation.configure({
			extensions: selectionForChild({ remove: remove.map((e) => e.name) }),
			...(options.cwd === undefined ? {} : { cwd: options.cwd }),
		}, context);
		return;
	}
	const provider = providerOf(s);
	const info = modelInfo(models, s.modelId, provider);
	if (!info) throw new Error(`Unknown model ${s.modelId}`);
	options.contextLimits?.set(Number(conversation.id), s.contextLimit);
	options.conversations?.set(Number(conversation.id), conversation);
	// Effective thinking: the per-chat override when given, else the resolved (workspace/global) setting, clamped to
	// what this model supports (non-reasoning models only support "off", so clampThinkingLevel returns that).
	const level = isThinkingLevel(options.thinkingLevel) ? options.thinkingLevel : isThinkingLevel(s.thinkingLevel) ? s.thinkingLevel : "off";
	const model = models.getModel(provider, s.modelId);
	await conversation.configure({
		model: { provider, modelId: s.modelId },
		thinkingLevel: model ? clampThinkingLevel(model, level) : level,
		// Keep-going chats also get the DONE rule (see src/agent/keep-going.ts).
		// RULES-RESTART: keepInstructions (folder ensure failed in applyChat) leaves the stored
		// instructions untouched; every other field still applies.
		...(options.keepInstructions ? {} : { instructions: composeInstructions(options.instructions, options.location) + (options.rea ? `\n\n${REA_INSTRUCTIONS}` : "") + (options.android ? `\n\n${ANDROID_INSTRUCTIONS}` : "") + (options.keepGoing ? `\n\n${KEEP_GOING_PROMPT}` : "") + "\n\n" + SPOKEN_RULE }),
		// billion-context replaces compaction with folding (BC6); a chat with the switch off keeps compaction on.
		compaction: { ...compactionFor(s, info), enabled: options.billionContext === false },
		maxTurns: s.maxTurns,
		extensions: remove.length === 0 ? null : { remove },
		...(options.cwd === undefined ? {} : { cwd: options.cwd }),
		// modelTools narrowing: codemode-on chats send the funnel array. Off (voice, or the empty-funnel
		// fallback) omits the field so tools loaded by tool_search (object/array add) are not cleared.
		...(codemodeOn ? { modelTools: effectiveFunnel } : {}),
	}, context);
}

// The MCP extension for a server, by name. Removing it from a conversation switches the server off there.
export function mcpStub(name: string) {
	return defineExtension({ name: `mcp:${name}`, tools: [] });
}

// Stub removing the tool-search extension (extension name "tool-search") from a conversation: voice
// (noTools) chats are offered no tool_search. Its name must match createToolSearchExtension().name.
export function toolSearchStub() {
	return defineExtension({ name: "tool-search", tools: [] });
}

// Stub removing the codemode extension (extension name "codemode", verified in the installed
// createCodemodeExtension): every chat except an effectively-on codemode chat is offered no codemode tool.
// Its name must match createCodemodeExtension({...}).name.
export function codemodeStub() {
	return defineExtension({ name: "codemode", tools: [] });
}

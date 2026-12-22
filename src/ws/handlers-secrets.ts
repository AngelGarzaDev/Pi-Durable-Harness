// Arch F PR2-6: the secrets/portal/mcp WS handlers (16 message types), moved verbatim
// from handleMessage in src/server.ts. The only renames are the session receivers
// (send->socket.send, secretsReply->socket.secretsReply, the reauth limiter plus the
// reauthAt stamp ->socket.limitReauth()/socket.succeededReauth()/socket.markReauthed(),
// isReauthed(reauthAt, Date.now())->socket.reauthed(), reauthRefusal->socket.refusal,
// and the server-local helpers portalReply/auditPortal/mcpReply/mcpPath->socket.*) and
// the ctx receivers (config->ctx.config, secretStore->ctx.secretStore,
// portalStore->ctx.portalStore, mcp->ctx.mcp, accessToken->ctx.accessToken); imports
// from the owning modules keep their identical names. The three combined legacy
// branches (secrets set/remove, the portal change trio, the mcp change quad) keep one
// shared body each behind per-type wrapper exports, inner discriminant checks included,
// exactly as transcribed. userMessage comes from ./errors.ts (PR2-6 moved it and
// publicError there verbatim from src/server.ts so dispatch and handlers share them
// cycle-free). Shared bodies type their message parameter as the union of the
// per-type WsHandler parameters (Parameters<WsHandler<...>>[2]) rather than an
// inline discriminant object. This module never imports src/server.ts.
import { tokenMatches } from "../http/auth.js";
import { checkFolderName } from "../folders/chat-folder.js";
import { GITHUB_TOKEN_SECRET } from "../git/git-push.js";
import { isGrantableSecret, isPairSecretName, loadGithubRepos, normalizeRepo, saveGithubRepos, testGithubRepo, withPairing, withoutPairing } from "../git/github-repos.js";
import { readMcpConfig } from "../integrations/mcp-config.js";
import { loadGrants, saveGrants, withGrant } from "../secrets/secret-grants.js";
import { auditSecret, checkSecret, PROVIDER_SECRET_NAMES } from "../secrets/secret-store.js";
import { isCustomProviderSecretName } from "../chats/settings.js";
import type { AppContext } from "../app-context.js";
import { publicError, sendResult, userMessage } from "./errors.js";
import type { WsHandler, WsSession } from "./session.js";

export const handleSecretsList: WsHandler<"secrets.list"> = async (ctx, socket, msg) => {
	socket.send(socket.secretsReply());
};

export const handleSecretsReauth: WsHandler<"secrets.reauth"> = async (ctx, socket, msg) => {
	// Same per-address limit as the login form, so the app token cannot be guessed over the socket.
	const wait = socket.limitReauth();
	if (wait > 0) return sendResult(socket, false, { error: `Too many tries. Wait ${wait} seconds and try again.` });
	const given = typeof msg.token === "string" ? msg.token.trim() : "";
	if (!tokenMatches(given, ctx.accessToken)) {
		auditSecret(ctx.config.dataDir, { action: "reauth", outcome: "refused" });
		return sendResult(socket, false, { error: "That is not the app token." });
	}
	socket.markReauthed();
	socket.succeededReauth();
	auditSecret(ctx.config.dataDir, { action: "reauth", outcome: "ok" });
	socket.send(socket.secretsReply());
};

// Auditing is observability, not the operation: the audit write gets its own catch that only logs, so a
// failed audit append can never flip the reply (a saved secret must still answer success, and a refusal
// must still be sendable).
function auditSecretBestEffort(dataDir: string, entry: Parameters<typeof auditSecret>[1]): void {
	try {
		auditSecret(dataDir, entry);
	} catch (error) {
		console.error("secret audit failed:", error);
	}
}

async function handleSecretsSetRemove(ctx: AppContext, socket: WsSession, msg: Parameters<WsHandler<"secrets.set">>[2] | Parameters<WsHandler<"secrets.remove">>[2]): Promise<void> {
	const name = typeof msg.name === "string" ? msg.name : "";
	const action = msg.type === "secrets.set" ? "set" : "remove";
	if ((PROVIDER_SECRET_NAMES as readonly string[]).includes(name) || isCustomProviderSecretName(name)) return sendResult(socket, false, { error: "A provider key is changed in its provider key section, not here." });
	if (name.startsWith("search_")) return sendResult(socket, false, { error: "A search provider key is changed in its Search section, not here." });
	if (!socket.reauthed()) {
		auditSecretBestEffort(ctx.config.dataDir, { action, name, outcome: "refused", detail: "not re-authenticated" });
		return sendResult(socket, false, { error: "Enter the app token again to change secrets." });
	}
	try {
		if (msg.type === "secrets.set") {
			const value = typeof msg.value === "string" ? msg.value : "";
			// Validation messages are safe and shown verbatim; anything else is an unexpected store error
			// (e.g. a filesystem failure) and gets the generic public-error ref, never the raw message.
			const problem = checkSecret(name, value);
			if (problem) {
				auditSecretBestEffort(ctx.config.dataDir, { action, name, outcome: "refused", detail: problem });
				return sendResult(socket, false, { error: problem });
			}
			ctx.secretStore.set(name, value);
		} else if (!ctx.secretStore.remove(name)) return sendResult(socket, false, { error: "No secret with that name." });
	} catch (error) {
		auditSecretBestEffort(ctx.config.dataDir, { action, name, outcome: "refused", detail: error instanceof Error ? error.message : "error" });
		return sendResult(socket, false, { error: publicError(error) });
	}
	auditSecretBestEffort(ctx.config.dataDir, { action, name, outcome: "ok" });
	socket.send(socket.secretsReply());
}

export const handleSecretsSet: WsHandler<"secrets.set"> = (ctx, socket, msg) => handleSecretsSetRemove(ctx, socket, msg);

export const handleSecretsRemove: WsHandler<"secrets.remove"> = (ctx, socket, msg) => handleSecretsSetRemove(ctx, socket, msg);

export const handleSecretGrant: WsHandler<"secrets.grant"> = async (ctx, socket, msg) => {
	// Per-folder access to a secret. Needs the same re-authentication as changing secrets; the legacy GitHub token or a paired repo key only (PLAN GP3).
	const name = typeof msg.name === "string" ? msg.name : "";
	const folder = typeof msg.folder === "string" ? msg.folder : "";
	const on = msg.on === true;
	// Reauth first: probing grantability/existence before it would oracle paired-secret names to a
	// client that has not re-authenticated (reviewer LOW). Revoking (on=false) stays allowed for any
	// name: unpairing must not strand an existing grant.
	if (!socket.reauthed()) {
		auditSecretBestEffort(ctx.config.dataDir, { action: on ? "grant" : "revoke", name, outcome: "refused", detail: "not re-authenticated" });
		return sendResult(socket, false, { error: "Enter the app token again to change secrets." });
	}
	if (on && !isGrantableSecret(name, loadGithubRepos(ctx.config.dataDir))) return sendResult(socket, false, { error: `Only ${GITHUB_TOKEN_SECRET} and paired GitHub keys can be granted to a folder.` });
	if (on && !ctx.secretStore.list().some((x) => x.name === name)) return sendResult(socket, false, { error: `Save ${name} in Secrets before granting it to a folder.` });
	if (folder === "") {
		auditSecretBestEffort(ctx.config.dataDir, { action: on ? "grant" : "revoke", name, outcome: "refused", detail: "workspace-root grant refused" });
		return sendResult(socket, false, { error: "Secrets are granted per folder; there is no workspace-wide grant." });
	}
	const problem = checkFolderName(folder);
	if (problem) return sendResult(socket, false, { error: problem });
	saveGrants(ctx.config.dataDir, withGrant(loadGrants(ctx.config.dataDir), folder, name, on));
	auditSecretBestEffort(ctx.config.dataDir, { action: on ? "grant" : "revoke", name, outcome: "ok", detail: `folder ${folder}` });
	socket.send(socket.secretsReply());
	socket.send(await socket.chatList());
};

// Settings > Git repos pairing (PLAN GP3): pairings hold secret NAMES only; the token value stays in the
// secret store and is granted per folder through secrets.grant above. Pair/unpair need the app token
// again, like every other secret-adjacent change; both answer with the settings payload so the browser
// list re-renders from the same truth every other settings change uses.
export const handleGithubPair: WsHandler<"settings.github-pair"> = async (ctx, socket, msg) => {
	const secretName = typeof msg.secret === "string" ? msg.secret : undefined;
	if (!socket.reauthed()) {
		auditSecretBestEffort(ctx.config.dataDir, { action: "pair", name: secretName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal("pair a GitHub repo with a key"));
	}
	const normalized = normalizeRepo(msg.repo);
	if (!normalized) {
		auditSecretBestEffort(ctx.config.dataDir, { action: "pair", name: secretName, outcome: "refused", detail: "bad repo" });
		return sendResult(socket, false, { error: `Repo "${String(msg.repo ?? "")}" is not an owner/repo name or a https://github.com/owner/repo address.` });
	}
	const secret = typeof msg.secret === "string" ? msg.secret : "";
	if (!isPairSecretName(secret)) {
		auditSecretBestEffort(ctx.config.dataDir, { action: "pair", name: secretName, outcome: "refused", detail: normalized.key });
		return sendResult(socket, false, { error: "That secret name cannot hold a GitHub key (provider key names are not allowed)." });
	}
	if (!ctx.secretStore.list().some((x) => x.name === secret)) {
		auditSecretBestEffort(ctx.config.dataDir, { action: "pair", name: secret, outcome: "refused", detail: normalized.key });
		return sendResult(socket, false, { error: `Save ${secret} in Secrets first, then pair it.` });
	}
	saveGithubRepos(ctx.config.dataDir, withPairing(loadGithubRepos(ctx.config.dataDir), normalized.key, secret));
	auditSecretBestEffort(ctx.config.dataDir, { action: "pair", name: secret, outcome: "ok", detail: normalized.key });
	socket.send(socket.settingsPayload());
};

export const handleGithubUnpair: WsHandler<"settings.github-unpair"> = async (ctx, socket, msg) => {
	const repoName = typeof msg.repo === "string" ? msg.repo : undefined;
	if (!socket.reauthed()) {
		auditSecretBestEffort(ctx.config.dataDir, { action: "unpair", name: repoName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal("unpair a GitHub repo"));
	}
	const normalized = normalizeRepo(msg.repo);
	if (!normalized) {
		auditSecretBestEffort(ctx.config.dataDir, { action: "unpair", name: repoName, outcome: "refused", detail: "bad repo" });
		return sendResult(socket, false, { error: `Repo "${String(msg.repo ?? "")}" is not an owner/repo name or a https://github.com/owner/repo address.` });
	}
	saveGithubRepos(ctx.config.dataDir, withoutPairing(loadGithubRepos(ctx.config.dataDir), normalized.key));
	auditSecretBestEffort(ctx.config.dataDir, { action: "unpair", name: normalized.key, outcome: "ok" });
	socket.send(socket.settingsPayload());
};

// Ephemeral pairing-form test (PLAN GP3, MCP-test pattern): exactly one github-test reply on every path
// after the reauth gate; the candidate token is never stored, logged, or echoed (see testGithubRepo).
export const handleGithubTest: WsHandler<"github.test"> = async (ctx, socket, msg) => {
	const repoName = typeof msg.repo === "string" ? msg.repo : undefined;
	if (!socket.reauthed()) {
		auditSecretBestEffort(ctx.config.dataDir, { action: "test", name: repoName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal("test a GitHub repo connection"));
	}
	const result = await testGithubRepo({ repo: msg.repo, token: msg.token });
	// Names and repo keys only: the candidate token never reaches the audit log (testGithubRepo redacts it).
	auditSecretBestEffort(ctx.config.dataDir, result.ok ? { action: "test", name: result.repo, outcome: "ok" } : { action: "test", name: repoName, outcome: "failed", detail: result.error.slice(0, 200) });
	socket.send(result.ok ? { type: "github-test", repo: result.repo, ok: true } : { type: "github-test", repo: typeof msg.repo === "string" ? msg.repo : "", ok: false, error: result.error });
};

export const handlePortalStatus: WsHandler<"portal.status"> = async (ctx, socket, msg) => {
	socket.send(await socket.portalReply(socket.reauthed()));
};

async function handlePortalChange(ctx: AppContext, socket: WsSession, msg: Parameters<WsHandler<"portal.keygen">>[2] | Parameters<WsHandler<"portal.host-add">>[2] | Parameters<WsHandler<"portal.host-remove">>[2]): Promise<void> {
	if (!socket.reauthed()) return sendResult(socket, false, { error: "Enter the app token again to change remote access." });
	// The host/key is saved by the store calls below, so the one reply must reflect that saved truth: a
	// live-portal warning (or a failed live refresh after the save) rides the portal reply instead of a
	// failure result sent ahead of it (the client's requester settles on the first stamped reply, so a
	// failure first would report a saved host as failed). The portal payload's `error` field is the
	// status-line text showPortal renders, so the warning stays visible without reshaping the payload.
	let warning: string | undefined;
	let saved = false;
	try {
		if (msg.type === "portal.keygen") {
			const made = await ctx.portalStore.keygen(msg.replace === true);
			saved = true;
			try {
				socket.auditPortal(ctx.config.dataDir, { action: "keygen", replaced: msg.replace === true, fingerprint: made.fingerprint });
			} catch (error) {
				console.error("portal audit failed:", error);
			}
		}
		else if (msg.type === "portal.host-add") {
			const added = await ctx.portalStore.addHost({ scanId: String(msg.scanId ?? ""), name: String(msg.name ?? ""), user: String(msg.user ?? ""), confirmFingerprint: String(msg.confirmFingerprint ?? "") });
			saved = true;
			try {
				socket.auditPortal(ctx.config.dataDir, { action: "host-add", name: added.name, user: added.user, host: added.host, port: added.port, fingerprint: added.fingerprint });
			} catch (error) {
				console.error("portal audit failed:", error);
			}
			if (added.warning) warning = `Host "${added.name}" saved, but the live portal did not register it: ${added.warning}. It will be used after the portal restarts.`;
		} else {
			const removed = await ctx.portalStore.removeHost(String(msg.name ?? ""));
			saved = true;
			try {
				socket.auditPortal(ctx.config.dataDir, { action: "host-remove", name: String(msg.name ?? "") });
			} catch (error) {
				console.error("portal audit failed:", error);
			}
			if (removed.warning) warning = `Host removed, but the live portal did not unregister it: ${removed.warning}. It stops after the portal restarts.`;
		}
		try {
			await ctx.mcp.refreshHosts();
		} catch (error) {
			if (!saved) throw error;
			const refreshWarning = `Saved, but the live portal did not refresh: ${userMessage(error)}`;
			warning = warning ? `${warning} ${refreshWarning}` : refreshWarning;
		}
	} catch (error) {
		return sendResult(socket, false, { error: userMessage(error) });
	}
	const reply = await socket.portalReply(socket.reauthed());
	socket.send(warning && reply.type === "portal" ? { ...reply, error: reply.error ? `${warning} ${reply.error}` : warning } : reply);
}

export const handlePortalKeygen: WsHandler<"portal.keygen"> = (ctx, socket, msg) => handlePortalChange(ctx, socket, msg);

export const handlePortalHostAdd: WsHandler<"portal.host-add"> = (ctx, socket, msg) => handlePortalChange(ctx, socket, msg);

export const handlePortalHostRemove: WsHandler<"portal.host-remove"> = (ctx, socket, msg) => handlePortalChange(ctx, socket, msg);

export const handlePortalScan: WsHandler<"portal.scan"> = async (ctx, socket, msg) => {
	if (!socket.reauthed()) return socket.send(socket.refusal("scan a host for its key"));
	try {
		const scan = await ctx.portalStore.scan(String(msg.host ?? ""), msg.port === undefined ? 22 : Number(msg.port));
		socket.send({ type: "portal-scan", ...scan });
	} catch (error) {
		sendResult(socket, false, { error: userMessage(error) });
	}
};

export const handlePortalTest: WsHandler<"portal.test"> = async (ctx, socket, msg) => {
	if (!socket.reauthed()) return socket.send(socket.refusal("test a host connection"));
	try {
		const output = await ctx.portalStore.test(String(msg.name ?? ""));
		socket.send({ type: "portal-test", name: msg.name, ok: true, output: output.slice(0, 500) });
	} catch (error) {
		socket.send({ type: "portal-test", name: msg.name, ok: false, output: userMessage(error).slice(0, 500) });
	}
};

export const handleMcpList: WsHandler<"mcp.list"> = async (ctx, socket, msg) => {
	socket.send(socket.mcpReply());
};

async function handleMcpChange(ctx: AppContext, socket: WsSession, msg: Parameters<WsHandler<"mcp.add">>[2] | Parameters<WsHandler<"mcp.update">>[2] | Parameters<WsHandler<"mcp.remove">>[2] | Parameters<WsHandler<"mcp.reconnect">>[2]): Promise<void> {
	// Reconnect only restarts a server that is already configured, so it stays open.
	if (msg.type !== "mcp.reconnect" && !socket.reauthed()) return socket.send(socket.refusal("change MCP servers"));
	const name = typeof msg.name === "string" ? msg.name : "";
	let problem: string | undefined;
	if (msg.type === "mcp.add" || msg.type === "mcp.update") {
		if (typeof msg.config !== "object" || msg.config === null || Array.isArray(msg.config)) problem = "config must be an object";
		else if (msg.type === "mcp.add") problem = await ctx.mcp.add(name, msg.config);
		else if (!readMcpConfig(socket.mcpPath).entries.some((e) => e.name === name)) problem = `No server named "${name}".`;
		else problem = await ctx.mcp.add(name, msg.config, true);
	} else if (msg.type === "mcp.remove") problem = await ctx.mcp.remove(name);
	else problem = await ctx.mcp.reconnect(name);
	if (problem) return sendResult(socket, false, { error: problem });
	socket.send(socket.mcpReply());
}

export const handleMcpAdd: WsHandler<"mcp.add"> = (ctx, socket, msg) => handleMcpChange(ctx, socket, msg);

export const handleMcpUpdate: WsHandler<"mcp.update"> = (ctx, socket, msg) => handleMcpChange(ctx, socket, msg);

export const handleMcpRemove: WsHandler<"mcp.remove"> = (ctx, socket, msg) => handleMcpChange(ctx, socket, msg);

export const handleMcpReconnect: WsHandler<"mcp.reconnect"> = (ctx, socket, msg) => handleMcpChange(ctx, socket, msg);

// Settings "Test connection" (PLAN MK2): reauth-gated like add, ephemeral on the manager side.
// Exactly one custom mcp-test reply on every path (never mcpReply, which would wipe the form
// status the button is about to render); requestId stamping is the router's job.
export const handleMcpTest: WsHandler<"mcp.test"> = async (ctx, socket, msg) => {
	if (!socket.reauthed()) return socket.send(socket.refusal("test an MCP server connection"));
	const name = typeof msg.name === "string" ? msg.name : "";
	if (typeof msg.config !== "object" || msg.config === null || Array.isArray(msg.config)) {
		socket.send({ type: "mcp-test", name, ok: false, error: "config must be an object" });
		return;
	}
	const result = await ctx.mcp.testConnection(name, msg.config);
	socket.send(result.ok ? { type: "mcp-test", name, ok: true, tools: result.tools } : { type: "mcp-test", name, ok: false, error: result.error });
};

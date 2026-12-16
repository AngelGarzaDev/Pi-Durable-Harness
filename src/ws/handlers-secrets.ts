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
import { readMcpConfig } from "../integrations/mcp-config.js";
import { loadGrants, saveGrants, withGrant } from "../secrets/secret-grants.js";
import { auditSecret, PROVIDER_SECRET_NAMES } from "../secrets/secret-store.js";
import type { AppContext } from "../app-context.js";
import { sendResult, userMessage } from "./errors.js";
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

async function handleSecretsSetRemove(ctx: AppContext, socket: WsSession, msg: Parameters<WsHandler<"secrets.set">>[2] | Parameters<WsHandler<"secrets.remove">>[2]): Promise<void> {
	const name = typeof msg.name === "string" ? msg.name : "";
	if ((PROVIDER_SECRET_NAMES as readonly string[]).includes(name)) return sendResult(socket, false, { error: "A provider key is changed in its provider key section, not here." });
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: msg.type === "secrets.set" ? "set" : "remove", name, outcome: "refused", detail: "not re-authenticated" });
		return sendResult(socket, false, { error: "Enter the app token again to change secrets." });
	}
	try {
		if (msg.type === "secrets.set") ctx.secretStore.set(name, typeof msg.value === "string" ? msg.value : "");
		else if (!ctx.secretStore.remove(name)) return sendResult(socket, false, { error: "No secret with that name." });
		auditSecret(ctx.config.dataDir, { action: msg.type === "secrets.set" ? "set" : "remove", name, outcome: "ok" });
	} catch (error) {
		auditSecret(ctx.config.dataDir, { action: msg.type === "secrets.set" ? "set" : "remove", name, outcome: "refused", detail: error instanceof Error ? error.message : "error" });
		return sendResult(socket, false, { error: error instanceof Error ? error.message : "Could not save the secret." });
	}
	socket.send(socket.secretsReply());
}

export const handleSecretsSet: WsHandler<"secrets.set"> = (ctx, socket, msg) => handleSecretsSetRemove(ctx, socket, msg);

export const handleSecretsRemove: WsHandler<"secrets.remove"> = (ctx, socket, msg) => handleSecretsSetRemove(ctx, socket, msg);

export const handleSecretGrant: WsHandler<"secrets.grant"> = async (ctx, socket, msg) => {
	// Per-folder access to a secret. Needs the same re-authentication as changing secrets; GitHub token only for now.
	const name = typeof msg.name === "string" ? msg.name : "";
	const folder = typeof msg.folder === "string" ? msg.folder : "";
	const on = msg.on === true;
	if (name !== GITHUB_TOKEN_SECRET) return sendResult(socket, false, { error: `Only ${GITHUB_TOKEN_SECRET} can be granted to a folder.` });
	if (on && !ctx.secretStore.list().some((x) => x.name === name)) return sendResult(socket, false, { error: `Save ${name} in Secrets before granting it to a folder.` });
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: on ? "grant" : "revoke", name, outcome: "refused", detail: "not re-authenticated" });
		return sendResult(socket, false, { error: "Enter the app token again to change secrets." });
	}
	if (folder === "") {
		auditSecret(ctx.config.dataDir, { action: on ? "grant" : "revoke", name, outcome: "refused", detail: "workspace-root grant refused" });
		return sendResult(socket, false, { error: "Secrets are granted per folder; there is no workspace-wide grant." });
	}
	const problem = checkFolderName(folder);
	if (problem) return sendResult(socket, false, { error: problem });
	saveGrants(ctx.config.dataDir, withGrant(loadGrants(ctx.config.dataDir), folder, name, on));
	auditSecret(ctx.config.dataDir, { action: on ? "grant" : "revoke", name, outcome: "ok", detail: `folder ${folder}` });
	socket.send(socket.secretsReply());
	socket.send(await socket.chatList());
};

export const handlePortalStatus: WsHandler<"portal.status"> = async (ctx, socket, msg) => {
	socket.send(await socket.portalReply(socket.reauthed()));
};

async function handlePortalChange(ctx: AppContext, socket: WsSession, msg: Parameters<WsHandler<"portal.keygen">>[2] | Parameters<WsHandler<"portal.host-add">>[2] | Parameters<WsHandler<"portal.host-remove">>[2]): Promise<void> {
	if (!socket.reauthed()) return sendResult(socket, false, { error: "Enter the app token again to change remote access." });
	try {
		if (msg.type === "portal.keygen") {
			const made = await ctx.portalStore.keygen(msg.replace === true);
			socket.auditPortal(ctx.config.dataDir, { action: "keygen", replaced: msg.replace === true, fingerprint: made.fingerprint });
		}
		else if (msg.type === "portal.host-add") {
			const added = await ctx.portalStore.addHost({ scanId: String(msg.scanId ?? ""), name: String(msg.name ?? ""), user: String(msg.user ?? ""), confirmFingerprint: String(msg.confirmFingerprint ?? "") });
			socket.auditPortal(ctx.config.dataDir, { action: "host-add", name: added.name, user: added.user, host: added.host, port: added.port, fingerprint: added.fingerprint });
			if (added.warning) sendResult(socket, false, { error: `Host "${added.name}" saved, but the live portal did not register it: ${added.warning}. It will be used after the portal restarts.` });
		} else {
			const removed = await ctx.portalStore.removeHost(String(msg.name ?? ""));
			socket.auditPortal(ctx.config.dataDir, { action: "host-remove", name: String(msg.name ?? "") });
			if (removed.warning) sendResult(socket, false, { error: `Host removed, but the live portal did not unregister it: ${removed.warning}. It stops after the portal restarts.` });
		}
		await ctx.mcp.refreshHosts();
	} catch (error) {
		return sendResult(socket, false, { error: userMessage(error) });
	}
	socket.send(await socket.portalReply(socket.reauthed()));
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

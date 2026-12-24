// Arch F PR2-4: the folder/workspace/api-key WS handlers (workspace-agents get/save,
// api-keys-get, api-key-create, api-key-revoke, workspace-get, folder-order, folder-pin,
// folder-move, workspace-config, folder-delete, folder-rename — folder-pin and folder-move
// share one handler), moved verbatim from handleMessage in src/server.ts. The only renames
// are the session receivers (send->socket.send, active->socket.active,
// chatUsesFolder/readAgents/writeAgents/chatRows/workspaceReply/deleteFolderOnRunner/
// renameFolderOnRunner/broadcastPushAllow->socket.*, reauthed/refusal closures ->
// socket.reauthed()/socket.refusal()) and the ctx receivers for the server locals that
// alias AppContext fields (config/backend/harness/models/titles/hiddenChats/chatFolders/
// workspaceConfigs/conversationIndex/folderRules -> ctx.<field>); imports from the owning
// modules keep their identical names. This module never imports src/server.ts.
import type { ConversationId } from "@earendil-works/pi-durable";
import { checkLabel, createApiKey, loadApiKeys, publicApiKeys, revokeApiKey } from "../secrets/api-keys.js";
import { pruneChatMapsFor } from "../bootstrap.js";
import { saveTitles } from "../chats/chats.js";
import { checkFolderName, saveChatFolders } from "../folders/chat-folder.js";
import { planFolderDelete } from "../folders/delete-plan.js";
import { pinnedMove, pinnedSet, saveFolderPins } from "../folders/folder-pins.js";
import { saveChatOrder } from "../folders/chat-order.js";
import { planFolderRename } from "../folders/rename-plan.js";
import { context, modelInfo } from "../agent/harness.js";
import { nextVisibleChat, saveHiddenChats } from "../chats/hidden-chats.js";
import { loadGrants, saveGrants } from "../secrets/secret-grants.js";
import { auditSecret } from "../secrets/secret-store.js";
import { saveVoiceChats } from "../chats/voice-chats.js";
import { checkWorkspaceConfig, saveWorkspaceConfigs } from "../folders/workspace-config.js";
import { sendResult } from "./errors.js";
import type { WsHandler } from "./session.js";

// Auditing is observability, not the operation (mirrors auditSecretBestEffort in
// handlers-secrets.ts and auditPushBestEffort in handlers-interactions.ts): the audit
// gets its own catch that only logs, so a failed audit append after a save can never
// flip the reply or skip the broadcast/refusal that follows it.
function auditFolderBestEffort(dataDir: string, entry: Parameters<typeof auditSecret>[1]): void {
	try {
		auditSecret(dataDir, entry);
	} catch (error) {
		console.error("folder audit failed:", error);
	}
}

export const handleWorkspaceAgentsGet: WsHandler<"workspace.agents-get"> = async (ctx, socket, msg) => {
	const folder = typeof msg.folder === "string" ? msg.folder : "";
	if (!socket.chatUsesFolder(folder)) return sendResult(socket, false, { error: "No chat uses that folder." });
	const read = await socket.readAgents(folder);
	if ("error" in read) return sendResult(socket, false, { error: read.error });
	// Without AGENTS.md, a folder that still has old workspace text shows that text (it moves over on save).
	socket.send({ type: "workspace-agents", folder, found: read.found, text: read.found ? read.text : (ctx.folderRules.legacyText(folder) ?? "") });
};

export const handleWorkspaceAgentsSave: WsHandler<"workspace.agents-save"> = async (ctx, socket, msg) => {
	// Writes the folder's AGENTS.md on the runner. Every chat in the folder gets the new rules now.
	const folder = typeof msg.folder === "string" ? msg.folder : "";
	if (!socket.chatUsesFolder(folder)) return sendResult(socket, false, { error: "No chat uses that folder." });
	const text = typeof msg.text === "string" ? msg.text : undefined;
	if (text === undefined) return sendResult(socket, false, { error: "AGENTS.md must be text." });
	if (!(await socket.writeAgents(folder, text))) return sendResult(socket, false, { error: "The runner refused to write AGENTS.md." });
	ctx.folderRules.set(folder, text);
	ctx.folderRules.forgetLegacy(folder);
	await socket.applyFolder(folder);
	socket.send({ type: "workspace-agents", folder, found: true, text });
};

export const handleApiKeysGet: WsHandler<"api-key.list"> = async (ctx, socket, msg) => {
	socket.send({ type: "api-keys", keys: publicApiKeys(loadApiKeys(ctx.config.dataDir)) });
};

export const handleApiKeyCreate: WsHandler<"api-key.create"> = async (ctx, socket, msg) => {
	if (!socket.reauthed()) return socket.send(socket.refusal("create a Home Assistant voice key"));
	const problem = checkLabel(msg.label);
	if (problem) return sendResult(socket, false, { kind: "api-key", error: problem });
	const created = createApiKey(ctx.config.dataDir, msg.label);
	socket.send({ type: "api-key-created", key: created.key, record: { id: created.record.id, label: created.record.label, createdAt: created.record.createdAt } });
	socket.send({ type: "api-keys", keys: publicApiKeys(loadApiKeys(ctx.config.dataDir)) });
};

export const handleApiKeyRevoke: WsHandler<"api-key.revoke"> = async (ctx, socket, msg) => {
	if (!socket.reauthed()) return socket.send(socket.refusal("revoke a Home Assistant voice key"));
	if (!revokeApiKey(ctx.config.dataDir, String(msg.id))) return sendResult(socket, false, { kind: "api-key", error: "No key with that id." });
	socket.send({ type: "api-keys", keys: publicApiKeys(loadApiKeys(ctx.config.dataDir)) });
};

export const handleWorkspaceGet: WsHandler<"workspace.get"> = async (ctx, socket, msg) => {
	// Read-only: config, effective values and MCP servers for the dialog. Rules are read with workspace-agents-get.
	const folder = typeof msg.folder === "string" ? msg.folder : "";
	if (!socket.chatUsesFolder(folder)) return sendResult(socket, false, { error: "No chat uses that folder." });
	socket.send(await socket.workspaceReply(folder));
};

export const handleFolderOrder: WsHandler<"folder.order"> = async (ctx, socket, msg) => {
	// Drag reorder: save the whole visible folder order (only folders a chat actually uses,
	// no-folder excluded). Unfiled chat-<id> folders count here (chatList carries them)
	// even though knownFolders()/chatUsesFolder excludes them as dialog targets.
	const used = new Set(socket.chatRows().map((c) => c.folder).filter((f) => typeof f === "string" && f !== ""));
	ctx.folderPins = (Array.isArray(msg.folders) ? msg.folders : []).filter((f): f is string => typeof f === "string" && used.has(f));
	saveFolderPins(ctx.config.dataDir, ctx.folderPins);
	socket.send(await socket.chatList());
};

export const handleFolderPinMove: WsHandler<"folder.pin" | "folder.move"> = async (ctx, socket, msg) => {
	// Sidebar pins. The folder must be one a chat uses; that includes Unfiled chat-<id>
	// folders (pinned by their real name, labelled "Unfiled" in the sidebar), which
	// chatUsesFolder/knownFolders deliberately excludes as workspace-dialog targets.
	const folder = typeof msg.folder === "string" ? msg.folder : "";
	const used = new Set(socket.chatRows().map((c) => c.folder));
	if (!folder || !used.has(folder)) return sendResult(socket, false, { error: "No chat uses that folder." });
	if (msg.type === "folder.pin") ctx.folderPins = pinnedSet(ctx.folderPins, folder, msg.pinned === true);
	else if (ctx.folderPins.includes(folder)) ctx.folderPins = pinnedMove(ctx.folderPins, folder, msg.dir === -1 ? -1 : 1);
	saveFolderPins(ctx.config.dataDir, ctx.folderPins);
	socket.send(await socket.chatList());
};

export const handleChatOrder: WsHandler<"chat.order"> = async (ctx, socket, msg) => {
	// Drag reorder chats within one folder (PLAN CHAT-REORDER): save the folder's whole root order.
	// chatRows() is already hidden/task-filtered, so keeping only its rows for this folder bounds the
	// saved list to real chats of the folder. Forks are dropped (a fork whose parent is in the folder
	// follows its parent; an orphaned fork is a root, exactly as the client orders it) and the main
	// chat is dropped (it always sorts last). An empty cleaned list deletes the folder key, resetting
	// the folder to the default newest-first order. Like folder.order, only the requesting socket is
	// refreshed; other clients pick the order up on their next chat list.
	const folder = typeof msg.folder === "string" ? msg.folder : "";
	const rows = socket.chatRows();
	const used = new Set(rows.map((c) => c.folder).filter((f) => typeof f === "string" && f !== ""));
	if (!folder || !used.has(folder)) return sendResult(socket, false, { error: "No chat uses that folder." });
	// A malformed (non-array) payload must not wipe the saved order; an explicit [] is the reset.
	if (!Array.isArray(msg.chats)) return sendResult(socket, false, { error: "Chats must be an array." });
	const inFolder = rows.filter((c) => c.folder === folder);
	const byId = new Map(inFolder.map((c) => [c.id, c]));
	const mainId = ctx.root.id;
	const seen = new Set<number>();
	const cleaned: number[] = [];
	for (const id of msg.chats) {
		if (typeof id !== "number" || !Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
		seen.add(id);
		const row = byId.get(id);
		if (!row) continue;
		if (row.parentId !== undefined && byId.has(row.parentId)) continue;
		if (id === mainId) continue;
		cleaned.push(id);
	}
	if (!ctx.chatOrder) ctx.chatOrder = {};
	if (cleaned.length > 0) ctx.chatOrder[folder] = cleaned;
	else delete ctx.chatOrder[folder];
	saveChatOrder(ctx.config.dataDir, ctx.chatOrder);
	socket.send(await socket.chatList());
};

// Per-type wrappers for the router table (WsHandler<K> is invariant in K, so the combined
// handler above cannot fill either single-type slot directly); bodies are the shared one.
export const handleFolderPin: WsHandler<"folder.pin"> = (ctx, socket, msg) => handleFolderPinMove(ctx, socket, msg);
export const handleFolderMove: WsHandler<"folder.move"> = (ctx, socket, msg) => handleFolderPinMove(ctx, socket, msg);

export const handleWorkspaceConfig: WsHandler<"workspace.set-config"> = async (ctx, socket, msg) => {
	const folder = typeof msg.folder === "string" ? msg.folder : "";
	if (!socket.chatUsesFolder(folder)) return sendResult(socket, false, { error: "No chat uses that folder." });
	const checked = checkWorkspaceConfig(msg.config, ctx.settings, (m, prov) => modelInfo(ctx.models, m, prov));
	if ("error" in checked) return sendResult(socket, false, { error: checked.error });
	// Changing "Pushes without asking" needs the app token window, like the per-chat toggle: a locked save
	// that changes it is refused whole (nothing saved) and the dialog is resent so the box reverts. An
	// absent field (older clients, partial saves) reads as off and is not gated: turning off is safe.
	const pushNow = checked.config.pushWithoutAsking === true;
	const pushChanged = "pushWithoutAsking" in checked.config && pushNow !== (ctx.workspaceConfigs[folder]?.pushWithoutAsking === true);
	if (pushChanged && !socket.reauthed()) {
		auditFolderBestEffort(ctx.config.dataDir, { action: pushNow ? "grant" : "revoke", name: "push", outcome: "refused", detail: `allow always: not re-authenticated (folder ${folder})` });
		// Review fix: refusal FIRST, then the resent workspaceReply. Both are direct (stamped)
		// replies carrying the same requestId, so sending the reply first settled the caller's
		// wsRequester as success and the ok:false refusal could never reject it.
		socket.send(socket.refusal("change folder push permissions"));
		return socket.send(await socket.workspaceReply(folder));
	}
	if (Object.keys(checked.config).length > 0) ctx.workspaceConfigs[folder] = checked.config;
	else delete ctx.workspaceConfigs[folder];
	saveWorkspaceConfigs(ctx.config.dataDir, ctx.workspaceConfigs);
	if (pushChanged) {
		auditFolderBestEffort(ctx.config.dataDir, { action: pushNow ? "grant" : "revoke", name: "push", outcome: "ok", detail: `allow always ${pushNow ? "on" : "off"} for folder ${folder} (folder settings)` });
		socket.broadcastPushAllow(folder, pushNow);
	}
	await socket.applyFolder(folder);
	socket.send(await socket.workspaceReply(folder));
};

export const handleFolderDelete: WsHandler<"folder.delete"> = async (ctx, socket, msg) => {
	// Deletes a workspace folder: files on the runner first, then chats hidden and settings dropped (src/folders/delete-plan.ts).
	const folder = typeof msg.folder === "string" ? msg.folder : "";
	const problem = checkFolderName(folder);
	if (problem) return sendResult(socket, false, { error: problem });
	if (!socket.chatUsesFolder(folder)) return sendResult(socket, false, { error: "No chat uses that folder." });
	if (!socket.reauthed()) {
		auditFolderBestEffort(ctx.config.dataDir, { action: "remove", name: `folder:${folder}`, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal("delete a folder"));
	}
	if (!(await socket.deleteFolderOnRunner(folder))) return sendResult(socket, false, { error: "Could not delete that folder on the runner." });
	const plan = planFolderDelete({ folder, chatFolders: ctx.chatFolders, workspaceConfigs: ctx.workspaceConfigs, folderPins: ctx.folderPins, grants: loadGrants(ctx.config.dataDir), voiceChats: ctx.voiceChats, chatOrder: ctx.chatOrder ?? {} });
	for (const id of plan.chatIds) { ctx.hiddenChats.add(id); }
	saveHiddenChats(ctx.config.dataDir, ctx.hiddenChats, ctx.backend);
	delete ctx.workspaceConfigs[folder];
	saveWorkspaceConfigs(ctx.config.dataDir, ctx.workspaceConfigs);
	ctx.folderPins = plan.folderPins;
	saveFolderPins(ctx.config.dataDir, ctx.folderPins);
	if (ctx.chatOrder) {
		ctx.chatOrder = plan.chatOrder;
		saveChatOrder(ctx.config.dataDir, ctx.chatOrder);
	}
	if (loadGrants(ctx.config.dataDir)[folder] !== undefined) saveGrants(ctx.config.dataDir, plan.grants);
	delete ctx.voiceChats[folder];
	saveVoiceChats(ctx.config.dataDir, ctx.voiceChats, ctx.backend);
	socket.removeSchedulesFor(new Set(plan.chatIds));
	pruneChatMapsFor(ctx, new Set(plan.chatIds.map((chatId) => String(chatId))));
	ctx.folderRules.set(folder, "");
	ctx.folderRules.forgetLegacy(folder);
	auditFolderBestEffort(ctx.config.dataDir, { action: "remove", name: `folder:${folder}`, outcome: "ok", detail: `${plan.chatIds.length} chat(s) hidden` });
	if (plan.chatIds.includes(String(socket.active.id))) {
		// Same index query/predicate as the chat-delete fallback above (task-owned
		// included, hidden excluded, ascending); folder chats are hidden+tombstoned already.
		const visible = ctx.conversationIndex.all().map((r) => String(r.id)).filter((x) => !ctx.hiddenChats.has(x));
		const next = nextVisibleChat(visible, String(socket.active.id));
		const target = next === undefined ? undefined : await ctx.harness.conversation(next as unknown as ConversationId, context);
		if (target) {
			const chosen = next === undefined ? undefined : ctx.conversationIndex.get(Number(next));
			if (chosen) ctx.conversationIndex.add(chosen);
			await socket.openChat(target);
		} else {
			const conv = await ctx.harness.createConversation({ ownership: { kind: "ownerless" } }, context);
			ctx.conversationIndex.add({ id: conv.id, parentId: null, taskOwned: false });
			ctx.titles[String(conv.id)] = "Chat";
			saveTitles(ctx.config.dataDir, ctx.titles, ctx.backend);
			await socket.applyChat(conv, conv.id);
			await socket.openChat(conv);
		}
	}
	socket.send({ type: "folder-deleted", folder });
	socket.send(await socket.chatList());
};

export const handleFolderRename: WsHandler<"folder.rename"> = async (ctx, socket, msg) => {
	// Renames a workspace folder: the directory moves on the runner first, then every saved setting
	// follows to the new name (src/folders/rename-plan.ts). Chats keep ids, history and grants. No re-auth:
	// unlike delete this is reversible by renaming back.
	const folder = typeof msg.folder === "string" ? msg.folder : "";
	const newFolder = typeof msg.newFolder === "string" ? msg.newFolder.trim() : "";
	const problem = checkFolderName(folder) ?? checkFolderName(newFolder);
	if (problem) return sendResult(socket, false, { error: problem });
	if (!socket.chatUsesFolder(folder)) return sendResult(socket, false, { error: "No chat uses that folder." });
	if (newFolder === folder) return sendResult(socket, false, { error: "The new name is the same as the current name." });
	if (Object.values(ctx.chatFolders).includes(newFolder)) return sendResult(socket, false, { error: "Another chat already uses that folder name." });
	if (!(await socket.renameFolderOnRunner(folder, newFolder))) return sendResult(socket, false, { error: "Could not rename that folder on the runner. The new name may already exist there." });
	const plan = planFolderRename({ folder, newFolder, chatFolders: ctx.chatFolders, workspaceConfigs: ctx.workspaceConfigs, folderPins: ctx.folderPins, grants: loadGrants(ctx.config.dataDir), voiceChats: ctx.voiceChats, chatOrder: ctx.chatOrder ?? {} });
	for (const id of plan.chatIds) ctx.chatFolders[id] = newFolder;
	saveChatFolders(ctx.config.dataDir, ctx.chatFolders, ctx.backend);
	delete ctx.workspaceConfigs[folder];
	if (plan.workspaceConfigs[newFolder] !== undefined) ctx.workspaceConfigs[newFolder] = plan.workspaceConfigs[newFolder];
	saveWorkspaceConfigs(ctx.config.dataDir, ctx.workspaceConfigs);
	ctx.folderPins = plan.folderPins;
	saveFolderPins(ctx.config.dataDir, ctx.folderPins);
	if (ctx.chatOrder) {
		delete ctx.chatOrder[folder];
		if (plan.chatOrder[newFolder] !== undefined) ctx.chatOrder[newFolder] = plan.chatOrder[newFolder];
		saveChatOrder(ctx.config.dataDir, ctx.chatOrder);
	}
	if (loadGrants(ctx.config.dataDir)[folder] !== undefined) saveGrants(ctx.config.dataDir, plan.grants);
	ctx.voiceChats = plan.voiceChats;
	saveVoiceChats(ctx.config.dataDir, ctx.voiceChats, ctx.backend);
	ctx.folderRules.renameFolder(folder, newFolder);
	await socket.applyFolder(newFolder);
	socket.send({ type: "folder-renamed", folder, newFolder });
	socket.send(await socket.chatList());
};

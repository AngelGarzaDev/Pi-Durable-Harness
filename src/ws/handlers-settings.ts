// Arch F PR2-3: the 9 settings / per-chat-switch WS handlers (settings, git-remote,
// chat-instructions, review, billioncontext, delegates, chatmodel, thinking, keepgoing),
// moved verbatim from handleMessage in src/server.ts. The only renames are the session
// receivers (send->socket.send, active->socket.active, providerOfMsg/applyToAll/
// settingsPayload/reauthed/refusal/settingsFor/modelPayloadFor->socket.*) and the ctx
// receivers for the server locals that alias AppContext fields (models/harness stores/
// chatInstructions/backend/config -> ctx.<field>); imports from the owning modules keep
// their identical names. This module never imports src/server.ts.
import { checkChatInstructions, saveChatInstructions } from "../chats/chat-instructions.js";
import { checkRemoteUrl } from "../git/git-policy.js";
import { modelInfo } from "../agent/harness.js";
import { clampMaxContinues } from "../agent/keep-going.js";
import { checkSettings, isThinkingLevel, providerOf, resolveLanAllowSave, saveGitRemote, saveSettings, type ChatSettings } from "../chats/settings.js";
import { egressAllowFilePath, restoreEgressAllowFile, snapshotEgressAllowFile, writeEgressAllowFile } from "../lib/egress-allow-file.js";
import { sendResult } from "./errors.js";
import { unlockEnforcement } from "../extensions/billion-context/nudge.js";
import type { AppContext } from "../app-context.js";
import type { WsHandler } from "./session.js";

// CHILD-CONTROLS: a task-owned subagent chat keeps its spawn-time model/thinking/instructions
// and reads per-chat switches from its parent (CHILD-SETTINGS applyChat). Writes under the
// child id are therefore inert; refuse honestly instead of storing and replying as if applied.
function isSubagentChat(ctx: AppContext, id: unknown): boolean {
	return ctx.conversationIndex?.get(Number(id))?.taskOwned === true || ctx.subagentParents?.[String(id)] !== undefined;
}

export const handleSettings: WsHandler<"settings.set"> = async (ctx, socket, msg) => {
	// A missing provider keeps the historical anthropic default (only the review handler falls
	// back to the saved reviewer provider, BUG-13); an unrecognised one is refused.
	const provider = socket.providerOfMsg(msg.provider) ?? "anthropic";
	if (provider === "__invalid__") return sendResult(socket, false, { error: "Unknown provider." });
	const info = modelInfo(ctx.models, String(msg.modelId), provider);
	if (!info) return sendResult(socket, false, { error: "Unknown model." });
	if (typeof msg.contextLimit !== "number" || typeof msg.maxTurns !== "number") return sendResult(socket, false, { error: "Settings must be numbers." });
	const lanAllowCidrs = resolveLanAllowSave(msg.lanAllowCidrs, ctx.settings.lanAllowCidrs);
	const next: ChatSettings = { provider, modelId: info.id, thinkingLevel: isThinkingLevel(msg.thinkingLevel) ? msg.thinkingLevel : "off", contextLimit: msg.contextLimit, maxTurns: msg.maxTurns, ...(msg.maxSubagents !== undefined ? { maxSubagents: msg.maxSubagents } : ctx.settings.maxSubagents !== undefined ? { maxSubagents: ctx.settings.maxSubagents } : {}), ...(lanAllowCidrs !== undefined ? { lanAllowCidrs } : {}) };
	const problem = checkSettings(next, info);
	if (problem) return sendResult(socket, false, { error: problem });
	// LAN-GUI: publish changed ranges to the egress allow file (atomic rename) BEFORE saving the
	// settings, so a file failure refuses the whole save and changes nothing. If the settings save
	// then fails, restore the snapshotted pre-save file (or its absence) so egress keeps matching
	// the still-saved settings; boot sync in harness.ts is the backstop for a failed restore.
	let allowRestore: { path: string; snapshot: ReturnType<typeof snapshotEgressAllowFile> } | undefined;
	if (lanAllowCidrs !== ctx.settings.lanAllowCidrs) {
		const allowPath = egressAllowFilePath();
		if (allowPath) {
			const snapshot = snapshotEgressAllowFile(allowPath);
			writeEgressAllowFile(allowPath, lanAllowCidrs ?? "");
			allowRestore = { path: allowPath, snapshot };
		}
	}
	// Persist first, then apply: a save failure changes nothing (no chat runs the unsaved settings, and
	// ctx.settings stays in step with disk). A save throw propagates to the router's generic failure reply.
	try {
		saveSettings(ctx.config.dataDir, next);
	} catch (error) {
		if (allowRestore) {
			try {
				restoreEgressAllowFile(allowRestore.path, allowRestore.snapshot);
			} catch (restoreError) {
				console.error("LAN allow file restore after failed settings save failed: " + (restoreError instanceof Error ? restoreError.message : String(restoreError)));
			}
		}
		throw error;
	}
	ctx.settings = next;
	await socket.applyToAll(next);
	socket.send(socket.settingsPayload());
};

export const handleEnforcementUnlock: WsHandler<"enforcement.unlock"> = async (ctx, socket, msg) => {
	if (!socket.reauthed()) return socket.send(socket.refusal("unlock context enforcement"));
	const chatId = Number(msg.chatId ?? socket.active.id);
	const unlocked = unlockEnforcement(ctx.enforcement, chatId);
	return sendResult(socket, true, { unlocked });
};

export const handleGitRemote: WsHandler<"settings.git-remote"> = async (ctx, socket, msg) => {
	// The push target. Saved with the other settings; changing it needs no re-entry of the app token (it is not a secret).
	if (!socket.reauthed()) return socket.send(socket.refusal("change the git remote"));
	const checked = checkRemoteUrl(msg.url);
	if (!checked.ok) return sendResult(socket, false, { error: checked.error });
	saveGitRemote(ctx.config.dataDir, checked.url);
	socket.send(socket.settingsPayload());
};

export const handleChatInstructions: WsHandler<"settings.chat-instructions"> = async (ctx, socket, msg) => {
	// Extra instructions for this chat only. Applied from its next request.
	const problem = checkChatInstructions(msg.text);
	if (problem) return sendResult(socket, false, { error: problem });
	if (isSubagentChat(ctx, socket.active.id)) return sendResult(socket, false, { error: "This chat is a subagent: it keeps the role prompt it was spawned with, so per-chat instructions do not apply. Fork this chat to change them." });
	const text = (msg.text as string).trim();
	const key = String(socket.active.id);
	// Persist a candidate map first; the live map is aliased in server.ts, so it is mutated in place only
	// after the save succeeds (a save failure leaves the in-memory instructions matching disk).
	const nextInstructions = { ...ctx.chatInstructions };
	if (text) nextInstructions[key] = text;
	else delete nextInstructions[key];
	saveChatInstructions(ctx.config.dataDir, nextInstructions, ctx.backend);
	if (text) ctx.chatInstructions[key] = text;
	else delete ctx.chatInstructions[key];
	await socket.applyChat(socket.active, socket.active.id);
	socket.send({ type: "chat-instructions", conversationId: socket.active.id, instructions: text });
};

export const handleReview: WsHandler<"settings.review"> = async (ctx, socket, msg) => {
	// Answer review for this chat only. Takes effect on the next answer.
	const patch: { on?: boolean; reviewerModel?: string | null; reviewerProvider?: string | null } = {};
	if (msg.on !== undefined) patch.on = msg.on === true;
	if (msg.reviewerModel !== undefined) {
		const id = String(msg.reviewerModel);
		const rProvider = socket.providerOfMsg(msg.reviewerProvider) ?? providerOf(ctx.settings);
		if (rProvider === "__invalid__") return sendResult(socket, false, { error: "Unknown provider." });
		if (id !== "" && !modelInfo(ctx.models, id, rProvider)) return sendResult(socket, false, { error: "Unknown reviewer model." });
		patch.reviewerModel = id === "" ? null : id;
		patch.reviewerProvider = id === "" ? null : rProvider;
	}
	socket.send({ type: "review", conversationId: socket.active.id, ...ctx.reviews.update(socket.active.id, patch) });
};

export const handleBillionContext: WsHandler<"settings.billion-context"> = async (ctx, socket, msg) => {
	// Per chat. Folding off gives the chat Pi Durable's compaction back (applySettings); takes effect on the next request.
	// P1b protection fields are optional: present fields merge into the chat's protection config
	// (preserving `on`); a frame with neither `on` nor any protection field is refused as before.
	const patch: { protectedTools?: string[]; protectedLatestTools?: string[]; compressKeepRecent?: number; turnAligned?: boolean } = {};
	if (msg.protectedTools !== undefined) patch.protectedTools = msg.protectedTools;
	if (msg.protectedLatestTools !== undefined) patch.protectedLatestTools = msg.protectedLatestTools;
	if (msg.compressKeepRecent !== undefined) patch.compressKeepRecent = msg.compressKeepRecent;
	if (msg.turnAligned !== undefined) patch.turnAligned = msg.turnAligned;
	if (typeof msg.on !== "boolean" && Object.keys(patch).length === 0) return sendResult(socket, false, { error: "Billion-context switch needs on: true or false." });
	// Protection-only frames stay allowed: BC hooks resolve protection per conversation id.
	if (typeof msg.on === "boolean" && isSubagentChat(ctx, socket.active.id)) return sendResult(socket, false, { error: "This chat is a subagent: its billion-context switch is read from the parent chat, so this toggle does not apply. Fork this chat to change it." });
	if (typeof msg.on === "boolean") ctx.billionContext.update(socket.active.id, msg.on);
	if (Object.keys(patch).length > 0) ctx.billionContext.updateProtection(socket.active.id, patch);
	const config = ctx.billionContext.configFor(socket.active.id);
	const on = config.on !== false;
	await socket.applyChat(socket.active, socket.active.id);
	socket.send({ type: "billioncontext", conversationId: socket.active.id, on, config });
};

export const handleDelegates: WsHandler<"settings.delegates"> = async (ctx, socket, msg) => {
	// Per chat, on by default: a delegate call costs a full child run on top of the parent's (applyChat applies it).
	if (typeof msg.on !== "boolean") return sendResult(socket, false, { error: "Delegates switch needs on: true or false." });
	if (isSubagentChat(ctx, socket.active.id)) return sendResult(socket, false, { error: "This chat is a subagent: its delegates switch is read from the parent chat, so this toggle does not apply. Fork this chat to change it." });
	const on = ctx.delegates.update(socket.active.id, msg.on);
	await socket.applyChat(socket.active, socket.active.id);
	socket.send({ type: "delegates", conversationId: socket.active.id, on });
};

export const handleChatModel: WsHandler<"settings.chat-model"> = async (ctx, socket, msg) => {
	// Per chat. Empty/missing/non-string modelId clears the override (inherit workspace/global);
	// an unknown provider/model is refused and nothing is saved. Takes effect on the next request.
	let pending: { provider: string; modelId: string } | null = null;
	if (typeof msg.modelId === "string" && msg.modelId !== "") {
		const provider = socket.providerOfMsg(msg.provider) ?? providerOf(ctx.settings);
		if (provider === "__invalid__" || !modelInfo(ctx.models, msg.modelId, provider)) return sendResult(socket, false, { error: "Unknown model." });
		pending = { provider, modelId: msg.modelId };
	}
	if (isSubagentChat(ctx, socket.active.id)) return sendResult(socket, false, { error: "This chat is a subagent: it keeps the model it was spawned with, so per-chat model changes do not apply. Fork this chat to change its model." });
	ctx.chatModels.update(socket.active.id, pending);
	await socket.applyChat(socket.active, socket.active.id);
	socket.send({ type: "chatmodel", conversationId: socket.active.id, model: socket.modelPayloadFor(socket.active.id, socket.settingsFor(socket.active.id)) });
};

export const handleThinking: WsHandler<"settings.thinking"> = async (ctx, socket, msg) => {
	// Per chat. null/"" clears the override (inherit workspace/global); takes effect on the next request.
	const raw = msg.level;
	if (raw !== undefined && raw !== null && raw !== "" && !isThinkingLevel(raw)) return sendResult(socket, false, { error: "Unknown thinking level." });
	if (isSubagentChat(ctx, socket.active.id)) return sendResult(socket, false, { error: "This chat is a subagent: it keeps the thinking level it was spawned with, so per-chat thinking changes do not apply. Fork this chat to change it." });
	const level = ctx.thinking.update(socket.active.id, isThinkingLevel(raw) ? raw : null);
	await socket.applyChat(socket.active, socket.active.id);
	socket.send({ type: "thinking", conversationId: socket.active.id, level, global: socket.settingsFor(socket.active.id).thinkingLevel ?? "off" });
};

export const handleKeepGoing: WsHandler<"settings.keep-going"> = async (ctx, socket, msg) => {
	// Per chat. Takes effect on the next answer (the instructions change with the switch).
	const patch: { on?: boolean; maxContinues?: number | null } = {};
	if (msg.on !== undefined) patch.on = msg.on === true;
	if (msg.maxContinues !== undefined) patch.maxContinues = msg.maxContinues === null ? null : clampMaxContinues(msg.maxContinues);
	if (msg.voiceHold !== undefined) {
		// In-memory per-chat hold, owned by this socket: no subagent refusal (the persisted switch below still refuses).
		const target = typeof msg.conversationId === "number" && Number.isInteger(msg.conversationId) && msg.conversationId > 0 ? msg.conversationId : socket.active.id;
		ctx.keepGoing.setVoiceHold(target, msg.voiceHold === true, socket);
		if (msg.on === undefined && msg.maxContinues === undefined) return sendResult(socket, true, {});
	}
	if (isSubagentChat(ctx, socket.active.id)) return sendResult(socket, false, { error: "This chat is a subagent: its keep-going switch is read from the parent chat, so this toggle does not apply. Fork this chat to change it." });
	const next = ctx.keepGoing.update(socket.active.id, patch);
	await socket.applyChat(socket.active, socket.active.id);
	socket.send({ type: "keepgoing", conversationId: socket.active.id, ...next });
};

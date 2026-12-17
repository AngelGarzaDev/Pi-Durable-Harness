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
import { checkSettings, isThinkingLevel, providerOf, saveGitRemote, saveSettings, type ChatSettings } from "../chats/settings.js";
import { sendResult } from "./errors.js";
import type { WsHandler } from "./session.js";

export const handleSettings: WsHandler<"settings.set"> = async (ctx, socket, msg) => {
	// A missing provider keeps the historical anthropic default (only the review handler falls
	// back to the saved reviewer provider, BUG-13); an unrecognised one is refused.
	const provider = socket.providerOfMsg(msg.provider) ?? "anthropic";
	if (provider === "__invalid__") return sendResult(socket, false, { error: "Unknown provider." });
	const info = modelInfo(ctx.models, String(msg.modelId), provider);
	if (!info) return sendResult(socket, false, { error: "Unknown model." });
	if (typeof msg.contextLimit !== "number" || typeof msg.maxTurns !== "number") return sendResult(socket, false, { error: "Settings must be numbers." });
	const next: ChatSettings = { provider, modelId: info.id, thinkingLevel: isThinkingLevel(msg.thinkingLevel) ? msg.thinkingLevel : "off", contextLimit: msg.contextLimit, maxTurns: msg.maxTurns, ...(msg.maxSubagents !== undefined ? { maxSubagents: msg.maxSubagents } : ctx.settings.maxSubagents !== undefined ? { maxSubagents: ctx.settings.maxSubagents } : {}) };
	const problem = checkSettings(next, info);
	if (problem) return sendResult(socket, false, { error: problem });
	// Persist first, then apply: a save failure changes nothing (no chat runs the unsaved settings, and
	// ctx.settings stays in step with disk). A save throw propagates to the router's generic failure reply.
	saveSettings(ctx.config.dataDir, next);
	ctx.settings = next;
	await socket.applyToAll(next);
	socket.send(socket.settingsPayload());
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
	const on = ctx.delegates.update(socket.active.id, msg.on);
	await socket.applyChat(socket.active, socket.active.id);
	socket.send({ type: "delegates", conversationId: socket.active.id, on });
};

export const handleChatModel: WsHandler<"settings.chat-model"> = async (ctx, socket, msg) => {
	// Per chat. Empty/missing/non-string modelId clears the override (inherit workspace/global);
	// an unknown provider/model is refused and nothing is saved. Takes effect on the next request.
	if (typeof msg.modelId !== "string" || msg.modelId === "") {
		ctx.chatModels.update(socket.active.id, null);
	} else {
		const modelId = msg.modelId;
		const provider = socket.providerOfMsg(msg.provider) ?? providerOf(ctx.settings);
		if (provider === "__invalid__" || !modelInfo(ctx.models, modelId, provider)) return sendResult(socket, false, { error: "Unknown model." });
		ctx.chatModels.update(socket.active.id, { provider, modelId });
	}
	await socket.applyChat(socket.active, socket.active.id);
	socket.send({ type: "chatmodel", conversationId: socket.active.id, model: socket.modelPayloadFor(socket.active.id, socket.settingsFor(socket.active.id)) });
};

export const handleThinking: WsHandler<"settings.thinking"> = async (ctx, socket, msg) => {
	// Per chat. null/"" clears the override (inherit workspace/global); takes effect on the next request.
	const raw = msg.level;
	if (raw !== undefined && raw !== null && raw !== "" && !isThinkingLevel(raw)) return sendResult(socket, false, { error: "Unknown thinking level." });
	const level = ctx.thinking.update(socket.active.id, isThinkingLevel(raw) ? raw : null);
	await socket.applyChat(socket.active, socket.active.id);
	socket.send({ type: "thinking", conversationId: socket.active.id, level, global: socket.settingsFor(socket.active.id).thinkingLevel ?? "off" });
};

export const handleKeepGoing: WsHandler<"settings.keep-going"> = async (ctx, socket, msg) => {
	// Per chat. Takes effect on the next answer (the instructions change with the switch).
	const patch: { on?: boolean; maxContinues?: number | null } = {};
	if (msg.on !== undefined) patch.on = msg.on === true;
	if (msg.maxContinues !== undefined) patch.maxContinues = msg.maxContinues === null ? null : clampMaxContinues(msg.maxContinues);
	const next = ctx.keepGoing.update(socket.active.id, patch);
	await socket.applyChat(socket.active, socket.active.id);
	socket.send({ type: "keepgoing", conversationId: socket.active.id, ...next });
};

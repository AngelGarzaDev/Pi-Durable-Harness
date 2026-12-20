// Arch F PR2-5: the system/auth/voice WS handlers (build-status, auth-status, auth-set,
// auth-clear, audio-url, voice-status), moved verbatim from handleMessage in src/server.ts.
// (voice-stt/voice-tts moved to the voice socket in PLAN V0-2: src/ws/voice-socket.ts.)
// The only renames are the session receivers
// (send->socket.send, BUILD_ID->socket.buildId, reauthed/refusal closures ->
// socket.reauthed()/socket.refusal(), and the server-local helpers these bodies call
// authPayload/voiceMessage/publicError->socket.*) and the ctx receivers
// (config/models->ctx.config/ctx.models); imports from the owning modules keep their
// identical names. publicError itself stays server-local until PR2-6 moves it into
// src/ws/router.ts. This module never imports src/server.ts.
import { checkAudioUrl, checkTtsEmotion, saveAudioUrls } from "../integrations/audio-settings.js";
import { makeVoice } from "../bootstrap.js";
import { checkProviderKeyFormat, clearProviderKey, PROVIDER_SECRET_BY_ID, setProviderKey } from "../secrets/credentials.js";
import { auditSecret } from "../secrets/secret-store.js";
import { isSearchProviderId, searchProviderDef, searchSecretName } from "../integrations/search-settings.js";
import { WEB_SEARCH_SERVER } from "../integrations/web-search.js";
import { sendResult } from "./errors.js";
import type { WsHandler, WsSession } from "./session.js";

export const handleBuildStatus: WsHandler<"build.status"> = async (ctx, socket, msg) => {
	socket.send({ type: "build", id: socket.buildId });
};

export const handleAuthStatus: WsHandler<"auth.status"> = async (ctx, socket, msg) => {
	socket.send(await socket.authPayload());
};

export const handleAuthSet: WsHandler<"auth.set"> = async (ctx, socket, msg) => {
	const provider = socket.providerOfMsg(msg.provider) ?? "anthropic";
	if (provider === "__invalid__") return sendResult(socket, false, { error: "Unknown provider." });
	const secretName = PROVIDER_SECRET_BY_ID[provider]!;
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: "set", name: secretName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal(`change the ${provider} key`));
	}
	const key = typeof msg.key === "string" ? msg.key.trim() : "";
	const problem = checkProviderKeyFormat(provider, key);
	if (problem) return sendResult(socket, false, { error: problem });
	// D4: a browser-entered key is only stored encrypted (the mandatory secret store).
	await setProviderKey(ctx.models, provider, key);
	auditSecret(ctx.config.dataDir, { action: "set", name: secretName, outcome: "ok" });
	socket.send(await socket.authPayload());
};

export const handleAuthClear: WsHandler<"auth.clear"> = async (ctx, socket, msg) => {
	const provider = socket.providerOfMsg(msg.provider) ?? "anthropic";
	if (provider === "__invalid__") return sendResult(socket, false, { error: "Unknown provider." });
	const secretName = PROVIDER_SECRET_BY_ID[provider]!;
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: "remove", name: secretName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal(`remove the ${provider} key`));
	}
	await clearProviderKey(ctx.models, provider);
	auditSecret(ctx.config.dataDir, { action: "remove", name: secretName, outcome: "ok" });
	socket.send(await socket.authPayload());
};

// Search-engine settings (Settings page): the provider choice/base URL are non-secret server-side settings;
// a provider API key goes into the encrypted secret store (search_<provider>_api_key) and only the SELECTED
// provider's key is injected as env at web-server spawn (search-settings.ts). Every change reauth-gates,
// audits by secret name, restarts the web builtin so the new env/config lands, and replies with the settings
// payload (has-key booleans only — key values are never sent back). Restart failure is swallowed like the
// audio-URL rebuild: the save already landed and the next natural restart picks it up.
async function restartWebSearch(ctx: Parameters<WsHandler<"search.set">>[0]): Promise<void> {
	await ctx.mcp.restartBuiltin(WEB_SEARCH_SERVER).catch(() => {});
}

export const handleSearchSet: WsHandler<"search.set"> = async (ctx, socket, msg) => {
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: "set", name: "search_settings", outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal("change search settings"));
	}
	const error = ctx.searchSettings.save({ provider: msg.provider, baseUrl: msg.baseUrl });
	if (error) return sendResult(socket, false, { error });
	auditSecret(ctx.config.dataDir, { action: "set", name: "search_settings", outcome: "ok" });
	await restartWebSearch(ctx);
	socket.send(socket.settingsPayload());
};

export const handleSearchKey: WsHandler<"search.key"> = async (ctx, socket, msg) => {
	if (!isSearchProviderId(msg.provider) || !searchProviderDef(msg.provider)?.envKey) return sendResult(socket, false, { error: "Unknown search provider." });
	const secretName = searchSecretName(msg.provider);
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: "set", name: secretName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal(`change the ${msg.provider} search key`));
	}
	const key = typeof msg.key === "string" ? msg.key.trim() : "";
	if (!key) return sendResult(socket, false, { error: "An API key is required — leave the field empty and use Clear saved key to remove one." });
	try {
		ctx.secretStore.set(secretName, key);
	} catch (error) {
		return sendResult(socket, false, { error: error instanceof Error ? error.message : String(error) });
	}
	auditSecret(ctx.config.dataDir, { action: "set", name: secretName, outcome: "ok" });
	await restartWebSearch(ctx);
	socket.send(socket.settingsPayload());
};

export const handleSearchKeyClear: WsHandler<"search.key-remove"> = async (ctx, socket, msg) => {
	if (!isSearchProviderId(msg.provider) || !searchProviderDef(msg.provider)?.envKey) return sendResult(socket, false, { error: "Unknown search provider." });
	const secretName = searchSecretName(msg.provider);
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: "remove", name: secretName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal(`clear the ${msg.provider} search key`));
	}
	ctx.secretStore.remove(secretName);
	auditSecret(ctx.config.dataDir, { action: "remove", name: secretName, outcome: "ok" });
	await restartWebSearch(ctx);
	socket.send(socket.settingsPayload());
};

export const handleAudioUrl: WsHandler<"audio.url"> = async (ctx, socket, msg) => {
	// The voice server addresses (and the optional TTS emotion tag). Everything is validated
	// before anything is saved, so a bad address or tag changes nothing; a client that sends no
	// ttsEmotion keeps the saved tag while its addresses are saved. The voice client is rebuilt
	// at once after a good save.
	if (!socket.reauthed()) return socket.send(socket.refusal("change the voice server address"));
	const checkedTts = checkAudioUrl(msg.ttsUrl);
	if (!checkedTts.ok) return sendResult(socket, false, { error: checkedTts.error });
	const checkedStt = checkAudioUrl(msg.sttUrl);
	if (!checkedStt.ok) return sendResult(socket, false, { error: checkedStt.error });
	let checkedEmotion: string | undefined;
	if (msg.ttsEmotion !== undefined) {
		const checked = checkTtsEmotion(msg.ttsEmotion);
		if (!checked.ok) return sendResult(socket, false, { error: checked.error });
		checkedEmotion = checked.emotion;
	}
	saveAudioUrls(ctx.config.dataDir, checkedTts.url, checkedStt.url, checkedEmotion);
	// The URLs are saved; rebuilding the client or writing the audit line must not flip the reply to a
	// failure for an already-saved change, so both are best-effort (logged; the old client is kept on failure).
	try {
		ctx.voice = makeVoice(ctx.config);
	} catch (error) {
		console.error("voice client rebuild failed after saving audio URLs:", error);
	}
	// Audited like a provider-key change (same entry shape as auth.set/clear above): redirecting the voice
	// servers is a trust change, so it leaves a line in the secret audit log.
	try {
		auditSecret(ctx.config.dataDir, { action: "set", name: "audio-url", outcome: "ok" });
	} catch (error) {
		console.error("secret audit failed:", error);
	}
	socket.send(socket.settingsPayload());
	socket.send(socket.voiceMessage());
};

export const handleVoiceStatus: WsHandler<"voice.status"> = async (ctx, socket, msg) => {
	socket.send(socket.voiceMessage());
};

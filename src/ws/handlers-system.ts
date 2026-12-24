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
import { checkAudioUrl, checkTtsEmotion, checkTtsModel, saveAudioUrls, isTurboTtsModel } from "../integrations/audio-settings.js";
import { readVoiceSample, setVoiceSampleEnrolled, voiceSampleMime } from "../integrations/voice-sample.js";
import { audioUrlsNow, makeVoice } from "../bootstrap.js";
import { checkProviderKeyFormat, clearProviderKey, PROVIDER_SECRET_BY_ID, setProviderKey } from "../secrets/credentials.js";
import { checkCustomBaseUrl, checkCustomProviderDef, compileCustomProvider, testCustomProviderConnection } from "../providers/custom-providers.js";
import { customProviderSecretName, isCustomProviderIdShape, registerCustomProviderId, unregisterCustomProviderId } from "../chats/settings.js";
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
	const secretName = PROVIDER_SECRET_BY_ID[provider] ?? customProviderSecretName(provider);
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
	const secretName = PROVIDER_SECRET_BY_ID[provider] ?? customProviderSecretName(provider);
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: "remove", name: secretName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal(`remove the ${provider} key`));
	}
	await clearProviderKey(ctx.models, provider);
	auditSecret(ctx.config.dataDir, { action: "remove", name: secretName, outcome: "ok" });
	socket.send(await socket.authPayload());
};

// Custom OpenAI-compatible providers (PLAN PROV1): definitions are non-secret server-side
// settings (providers.json); an optional key goes to the encrypted store under
// <id>_api_key and is never returned. Every change reauth-gates and audits by secret
// name (like auth.set/search.key) and replies with the settings payload (hasKey only).
function customProviderAuditName(id: unknown): string {
	return isCustomProviderIdShape(id) ? customProviderSecretName(id) : "custom_provider";
}

export const handleProvidersSet: WsHandler<"providers.set"> = async (ctx, socket, msg) => {
	const auditName = customProviderAuditName(msg.id);
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: "set", name: auditName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal("change custom provider settings"));
	}
	const checked = checkCustomProviderDef(msg);
	if (!checked.ok) return sendResult(socket, false, { error: checked.error });
	// Register before the format check (it only accepts registered custom ids); a bad
	// key for a brand-new id unregisters again so nothing half-saved is left behind.
	registerCustomProviderId(checked.def.id);
	const key = typeof msg.apiKey === "string" ? msg.apiKey.trim() : "";
	if (key) {
		const problem = checkProviderKeyFormat(checked.def.id, key);
		if (problem) {
			if (!ctx.customProviders.get(checked.def.id)) unregisterCustomProviderId(checked.def.id);
			return sendResult(socket, false, { error: problem });
		}
	}
	const def = checked.def;
	const prevDef = ctx.customProviders.get(def.id);
	const prevCred = key ? await ctx.credentials.read(def.id).catch(() => undefined) : undefined;
	const prevKey = prevCred?.type === "api_key" ? prevCred.key : undefined;
	ctx.models.setProvider(compileCustomProvider(def));
	try {
		if (key) await setProviderKey(ctx.models, def.id, key);
		ctx.customProviders.set(def);
	} catch {
		// Roll back Models, the secret, and (for a new id) the registry: a failed save
		// leaves the previous definition and key exactly as they were.
		if (key) {
			try {
				if (prevKey) await setProviderKey(ctx.models, def.id, prevKey);
				else await clearProviderKey(ctx.models, def.id);
			} catch { /* best effort: the definition itself was not saved */ }
		}
		if (prevDef) ctx.models.setProvider(compileCustomProvider(prevDef));
		else {
			ctx.models.deleteProvider(def.id);
			unregisterCustomProviderId(def.id);
		}
		return sendResult(socket, false, { error: "Could not save the custom provider." });
	}
	auditSecret(ctx.config.dataDir, { action: "set", name: customProviderSecretName(checked.def.id), outcome: "ok" });
	socket.send(socket.settingsPayload());
};

export const handleProvidersRemove: WsHandler<"providers.remove"> = async (ctx, socket, msg) => {
	const auditName = customProviderAuditName(msg.id);
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: "remove", name: auditName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal("remove a custom provider"));
	}
	if (typeof msg.id !== "string" || !msg.id.trim()) return sendResult(socket, false, { error: "Provider id must not be empty." });
	const def = ctx.customProviders.get(msg.id.trim());
	if (!def) return sendResult(socket, false, { error: "Unknown custom provider." });
	try {
		ctx.customProviders.remove(def.id);
	} catch {
		return sendResult(socket, false, { error: "Could not remove the custom provider." });
	}
	await clearProviderKey(ctx.models, def.id);
	ctx.models.deleteProvider(def.id);
	auditSecret(ctx.config.dataDir, { action: "remove", name: customProviderSecretName(def.id), outcome: "ok" });
	socket.send(socket.settingsPayload());
};

export const handleProvidersTest: WsHandler<"providers.test"> = async (ctx, socket, msg) => {
	const auditName = customProviderAuditName(msg.id);
	if (!socket.reauthed()) {
		auditSecret(ctx.config.dataDir, { action: "test", name: auditName, outcome: "refused", detail: "not re-authenticated" });
		return socket.send(socket.refusal("test a custom provider connection"));
	}
	let key = typeof msg.apiKey === "string" ? msg.apiKey.trim() : "";
	if (!key && typeof msg.id === "string") {
		// The stored key is only ever sent to the endpoint it was saved for: the id must be
		// a saved definition and the normalized base URL must equal that definition's URL.
		const def = ctx.customProviders.get(msg.id.trim());
		const checkedBase = checkCustomBaseUrl(msg.baseUrl);
		if (def && checkedBase.ok && checkedBase.url === def.baseUrl) {
			const cred = await ctx.credentials.read(def.id).catch(() => undefined);
			if (cred?.type === "api_key") key = cred.key ?? "";
		}
	}
	const result = await testCustomProviderConnection(msg.baseUrl, key || undefined);
	auditSecret(ctx.config.dataDir, { action: "test", name: auditName, outcome: result.ok ? "ok" : "failed" });
	socket.send(result.ok ? { type: "providers-test", ok: true, models: result.models } : { type: "providers-test", ok: false, error: result.error });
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
	let checkedModel: string | undefined;
	if (msg.ttsModel !== undefined) {
		const checked = checkTtsModel(msg.ttsModel);
		if (!checked.ok) return sendResult(socket, false, { error: checked.error });
		checkedModel = checked.model;
	}
	const prevVoice = ctx.voice;
	const prevUrls = audioUrlsNow(ctx.config);
	const prevSample = readVoiceSample(ctx.config.dataDir);
	saveAudioUrls(ctx.config.dataDir, checkedTts.url, checkedStt.url, checkedEmotion, checkedModel);
	const urls = audioUrlsNow(ctx.config);
	// A saved address or model change can invalidate (or enable) the cloned voice, so re-enrol the sample
	// with the server now configured. Enrolment runs on a temporary client that is NOT assigned to
	// ctx.voice: until the enrolled flag is settled the old client keeps answering speech consistently with
	// the old flag, so no window names a voice the new server does not have. Only then is the client rebuilt.
	try {
		const sample = readVoiceSample(ctx.config.dataDir);
		if (sample && !isTurboTtsModel(urls.ttsModel)) {
			const enrolClient = makeVoice(ctx.config);
			if (enrolClient.ttsAvailable) {
				try {
					await enrolClient.enrollVoice(sample.bytes, sample.meta.fileName, voiceSampleMime(sample.meta.ext));
					setVoiceSampleEnrolled(ctx.config.dataDir, true, sample.meta);
				} catch (error) {
					console.error("voice sample re-enrolment failed:", error);
					setVoiceSampleEnrolled(ctx.config.dataDir, false, sample.meta);
				}
			} else if (sample.meta.enrolled) {
				setVoiceSampleEnrolled(ctx.config.dataDir, false, sample.meta);
			}
		} else if (sample?.meta.enrolled) {
			setVoiceSampleEnrolled(ctx.config.dataDir, false, sample.meta);
		}
	} catch (error) {
		console.error("voice sample re-enrolment failed after saving audio URLs:", error);
	}
	// The previous TTS server still holds its copy of the sample; when the address moved or the model became
	// the clone-incapable default, tell it to drop the voice (best-effort, without blocking the reply).
	if (prevSample?.meta.enrolled && (prevUrls.ttsUrl !== urls.ttsUrl || isTurboTtsModel(urls.ttsModel))) {
		void prevVoice.deregisterVoice().catch((error) => {
			console.error("voice sample deregistration on the previous TTS server failed:", error);
		});
	}
	// The URLs are saved; rebuilding the client or writing the audit line must not flip the reply to a
	// failure for an already-saved change, so it is best-effort (logged; the old client is kept on failure).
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

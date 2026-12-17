// Arch F PR2-5: the system/auth/voice WS handlers (build-status, auth-status, auth-set,
// auth-clear, audio-url, voice-status, voice-stt, voice-tts), moved verbatim from
// handleMessage in src/server.ts. The only renames are the session receivers
// (send->socket.send, BUILD_ID->socket.buildId, reauthed/refusal closures ->
// socket.reauthed()/socket.refusal(), and the server-local helpers these bodies call
// authPayload/voiceMessage/publicError->socket.*) and the ctx receivers
// (config/models->ctx.config/ctx.models); imports from the owning modules keep their
// identical names. voiceFailure becomes handler-local below (it was a handleMessage-inner
// function declaration); publicError itself stays server-local until PR2-6 moves it into
// src/ws/router.ts. This module never imports src/server.ts.
import { checkAudioUrl, checkTtsEmotion, saveAudioUrls } from "../integrations/audio-settings.js";
import { makeVoice } from "../bootstrap.js";
import { checkProviderKeyFormat, clearProviderKey, PROVIDER_SECRET_BY_ID, setProviderKey } from "../secrets/credentials.js";
import { auditSecret } from "../secrets/secret-store.js";
import { MAX_AUDIO_BYTES, VoiceError } from "../integrations/voice.js";
import { sendResult } from "./errors.js";
import type { WsHandler, WsSession } from "./session.js";

// Voice failures carry a message that is safe to show (VoiceError); everything else is logged and generic.
function voiceFailure(socket: WsSession, error: unknown): undefined {
	if (error instanceof VoiceError) sendResult(socket, false, { error: error.message });
	else sendResult(socket, false, { error: socket.publicError(error) });
	return undefined;
}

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

export const handleVoiceStt: WsHandler<"voice.stt"> = async (ctx, socket, msg) => {
	// Base64 grows the clip by a third, so a string longer than this cannot be under the byte limit.
	if (typeof msg.audio !== "string" || !msg.audio) return sendResult(socket, false, { error: "No recording was sent." });
	if (msg.audio.length > Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 4) return sendResult(socket, false, { error: "The recording is too large." });
	const audio = Buffer.from(msg.audio, "base64");
	const text = await ctx.voice.transcribe(audio, typeof msg.mime === "string" ? msg.mime.slice(0, 100) : "", "en").catch((error) => voiceFailure(socket, error));
	if (text !== undefined) socket.send({ type: "voice-text", text });
};

export const handleVoiceTts: WsHandler<"voice.tts"> = async (ctx, socket, msg) => {
	if (typeof msg.text !== "string") return sendResult(socket, false, { error: "Nothing to read." });
	const wav = await ctx.voice.speak(msg.text).catch((error) => voiceFailure(socket, error));
	if (wav !== undefined) socket.send({ type: "voice-audio", audio: wav.toString("base64"), mime: "audio/wav" });
};

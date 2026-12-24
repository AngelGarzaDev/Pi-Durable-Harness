// Text shown above the transcript when the newest run ended without an answer.
// Pi Durable keeps the reason in the conversation's live document ("pi.live", field runFailure).

import type { JsonValue } from "@earendil-works/chord/json";

export type RunFailureLike = { reason?: string; detail?: string };

// The newest turn-limit check for the current request (src/agent/turn-limit.ts), when one was recorded.
export type TurnLimitCheckLike = { verdict?: unknown; reason?: unknown; continues?: unknown; maxContinues?: unknown };

export function failureNotice(docs: Record<string, unknown> | undefined, check?: TurnLimitCheckLike): string | undefined {
	const failure = (docs?.["pi.live"] as { runFailure?: RunFailureLike } | undefined)?.runFailure;
	if (!failure || typeof failure.reason !== "string") return undefined;
	switch (failure.reason) {
		case "turn_limit": {
			const detail = failure.detail ?? "several tool rounds";
			if (check?.verdict === "cap") {
				const limit = typeof check.maxContinues === "number" ? `${check.maxContinues} extra round${check.maxContinues === 1 ? "" : "s"}` : "the set limit";
				return `Stopped after ${detail}. The keep-going limit (${limit}) was reached, so it was not continued automatically. Raise the keep-going limit in this chat's settings, then send your message again.`;
			}
			if ((check?.verdict === "stuck" || check?.verdict === "deterministic" || check?.verdict === "error" || check?.verdict === "superseded") && typeof check.reason === "string" && check.reason) {
				return `Stopped after ${detail}. ${check.reason} Send a message to continue.`;
			}
			return `Stopped after ${detail}. Raise "Max tool rounds" in settings to let it run longer, then send your message again.`;
		}
		case "aborted":
			return "Stopped by you before an answer was finished.";
		case "model_error":
			return `The model returned an error: ${failure.detail ?? "unknown"}. Send your message again to retry.`;
		case "no_model":
			return `No model is available${failure.detail ? ` (${failure.detail})` : ""}. Pick a model in settings.`;
		default:
			return `The last answer did not finish (${failure.reason}${failure.detail ? `: ${failure.detail}` : ""}).`;
	}
}

// VF1: durable transcript entries for NEW main-model failures (the notice above is ephemeral).
// The server writes one entry per new model_error taskId (see WorkingTracker.onFailure in
// working-watch.ts); detail is provider text, so it is capped and control-stripped here.
export const MODEL_ERROR_KIND = "model-error";
export type ModelFailureLike = { taskId?: unknown; reason?: unknown; detail?: unknown };
const MODEL_ERROR_DETAIL_MAX = 500;

function cleanModelErrorText(value: unknown, max: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
	return cleaned || undefined;
}

export function modelErrorEntryData(failure: ModelFailureLike): Record<string, JsonValue> {
	const entry: Record<string, JsonValue> = { reason: cleanModelErrorText(failure.reason, 80) ?? "model_error" };
	const detail = cleanModelErrorText(failure.detail, MODEL_ERROR_DETAIL_MAX);
	if (detail) entry.detail = detail;
	const taskId = cleanModelErrorText(failure.taskId, 100);
	if (taskId) entry.taskId = taskId;
	return entry;
}

// The durable-write command for one model-error entry (VF1). Built here, not in
// src/server.ts, so the literal type:"write" stays out of server.ts: the protocol
// F3b bijection counts every type literal there as a ServerMessage producer.
export function modelErrorEntryCommand(failure: ModelFailureLike): { type: "write"; entry: { kind: typeof MODEL_ERROR_KIND; data: Record<string, JsonValue> } } {
	return { type: "write", entry: { kind: MODEL_ERROR_KIND, data: modelErrorEntryData(failure) } };
}

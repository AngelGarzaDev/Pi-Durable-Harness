// Text shown above the transcript when the newest run ended without an answer.
// Pi Durable keeps the reason in the conversation's live document ("pi.live", field runFailure).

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

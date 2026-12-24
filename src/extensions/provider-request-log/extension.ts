// Provider-request logging: one `provider-request` server log line per chat whenever the
// outgoing request shape changes (and on every anomaly), so a turn that ends text-only can be
// attributed after the fact — model choice vs a missing/empty tool loadout vs an explicit
// `tool_choice` restriction. Follows the `bc-nudge` decision-log pattern (../billion-context/
// nudge.ts): per-chat closure state, log on change only. See docs/bugs/harness-tool-choice-stop.md.
//
// The hook observes the body pi-ai built, before the Anthropic message-thread preparation
// downstream may strip `system`/`tools` for a continue request (the server keeps them; see
// src/agent/message-threads.ts). A `full` line therefore proves the loadout was built — a
// text-only reply after it is a model choice or a downstream effect, not a harness loadout cut.
// The handler never alters the payload: it returns undefined on every call.
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
import { makeUsageLogHandler } from "./usage.js";

export const PROVIDER_REQUEST_LOG_EXTENSION = "provider-request-log";

export type ProviderRequestSummary = {
	api: string;
	model: string;
	mode: string;
	toolCount: number | null;
	toolNames: readonly string[];
	toolChoice: string;
};

type Rec = Record<string, unknown>;

const isRecord = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

function truncate(s: string, max: number): string {
	return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function toolName(t: unknown): string {
	if (!isRecord(t)) return "?";
	if (typeof t.name === "string" && t.name) return t.name;
	if (isRecord(t.function) && typeof t.function.name === "string" && t.function.name) return t.function.name;
	if (typeof t.id === "string" && t.id) return t.id;
	return "?";
}

function toolChoiceText(v: unknown): string {
	if (v === undefined) return "absent";
	if (typeof v === "string") return truncate(v || "empty", 48);
	if (isRecord(v)) {
		const type = typeof v.type === "string" && v.type ? v.type : "?";
		const name =
			typeof v.name === "string" && v.name
				? v.name
				: typeof v.id === "string" && v.id
					? v.id
					: isRecord(v.function) && typeof v.function.name === "string" && v.function.name
						? v.function.name
						: "";
		return truncate(name ? `${type}:${name}` : type, 48);
	}
	return truncate(String(v), 48);
}

/** Pure shape summary of one built provider request body. Never throws on odd payloads. */
export function summarizeProviderRequest(model: unknown, payload: unknown): ProviderRequestSummary {
	const m = isRecord(model) ? model : undefined;
	const api = typeof m?.api === "string" && m.api ? m.api : "unknown";
	const modelId = typeof m?.id === "string" && m.id ? m.id : typeof m?.id === "number" ? String(m.id) : "unknown";
	if (!isRecord(payload)) return { api, model: modelId, mode: "opaque", toolCount: null, toolNames: [], toolChoice: "absent" };
	const tools = Array.isArray(payload.tools) ? payload.tools : undefined;
	// Defensive: installed pi-ai runs this seam before thread preparation, so a thread marker is
	// not expected here; kept so synthetic/future payloads classify honestly.
	const thread = isRecord(payload.thread) && typeof payload.thread.type === "string" && payload.thread.type ? payload.thread.type : undefined;
	const mode = thread ? `thread-${thread}` : tools ? (tools.length ? "full" : "no-tools") : "no-tools";
	return {
		api,
		model: modelId,
		mode,
		toolCount: tools ? tools.length : null,
		toolNames: tools ? tools.map(toolName) : [],
		toolChoice: toolChoiceText(payload.tool_choice),
	};
}

export function makeProviderRequestLogHandler(log: (line: string) => void = (line) => console.log(line)) {
	const lastByChat = new Map<string, string>();
	return (request: { readonly model?: unknown; readonly payload: unknown }, api: { readonly conversationId?: unknown }) => {
		const chat =
			api?.conversationId === undefined || api?.conversationId === null || api?.conversationId === ""
				? "unknown"
				: String(api.conversationId);
		const s = summarizeProviderRequest(request?.model, request?.payload);
		const signature = [s.api, s.model, s.mode, s.toolChoice, s.toolCount === null ? "absent" : s.toolNames.join(",")].join("|");
		// Anomalies always log: any tool_choice present, an empty tool list, or tools absent
		// outside an explicit thread marker (thread continues keep tools server-side).
		const anomaly = s.toolChoice !== "absent" || s.toolCount === 0 || (s.toolCount === null && !s.mode.startsWith("thread-"));
		if (!anomaly && lastByChat.get(chat) === signature) return undefined;
		lastByChat.set(chat, signature);
		const clean = (v: string) => v.replace(/\s+/g, "_");
		const names = s.toolNames.length ? truncate(s.toolNames.join(","), 240) : "none";
		log(
			`provider-request chat=${clean(chat)} api=${clean(s.api)} model=${clean(s.model)} mode=${clean(s.mode)} tools=${s.toolCount === null ? "absent" : s.toolCount} toolChoice=${clean(s.toolChoice)} names=${clean(names)}`,
		);
		return undefined;
	};
}

export function providerRequestLogExtension() {
	return defineExtension({
		name: PROVIDER_REQUEST_LOG_EXTENSION,
		hooks: [
			hook(GenerationTask, {
				beforeProviderRequest: makeProviderRequestLogHandler(),
				afterResponse: makeUsageLogHandler(),
			}),
		],
	});
}

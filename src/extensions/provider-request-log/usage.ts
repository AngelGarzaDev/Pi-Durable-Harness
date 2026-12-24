// Provider-usage logging (CACHE-LOG, docs/agents/cards/CACHE.md): one `provider-usage` server
// log line per model answer with its cache use, so a lost prompt cache is visible after the
// fact (the footer averages the whole chat, which hides single lost caches). Per-chat closure
// state like the request log in extension.ts: only the previous answer's model, prompt size
// and time are kept. Message text is never logged, and odd shapes never throw.

type Rec = Record<string, unknown>;

const isRecord = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

function num(v: unknown): number {
	return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function clean(v: string): string {
	return v.replace(/\s+/g, "_");
}

function costText(usage: Rec): string {
	const cost = isRecord(usage.cost) ? num(usage.cost.total) : 0;
	const present = isRecord(usage.cost) && typeof usage.cost.total === "number" && Number.isFinite(usage.cost.total);
	if (!present) return "0";
	return Math.abs(cost) >= 1e21 ? String(cost) : cost.toFixed(5);
}

function modelText(message: Rec): string {
	const provider = typeof message.provider === "string" && message.provider ? message.provider : "";
	const model = typeof message.model === "string" && message.model ? message.model : "";
	return clean(provider && model ? provider + "/" + model : model || provider || "unknown");
}

function nowMs(api: { readonly now?: unknown }): number {
	try {
		if (typeof api?.now === "function") {
			const t = (api.now as () => unknown)();
			if (typeof t === "number" && Number.isFinite(t)) return t;
		}
	} catch {
		/* fall through to the wall clock */
	}
	return Date.now();
}

export function makeUsageLogHandler(log: (line: string) => void = (line) => console.log(line)) {
	const lastByChat = new Map<string, { model: string; prompt: number; at: number }>();
	return (message: unknown, api: { readonly conversationId?: unknown; readonly now?: unknown }) => {
		const chat =
			api?.conversationId === undefined || api?.conversationId === null || api?.conversationId === ""
				? "unknown"
				: String(api.conversationId);
		if (!isRecord(message) || !isRecord(message.usage)) return;
		const usage = message.usage;
		const input = num(usage.input);
		const cacheRead = num(usage.cacheRead);
		const cacheWrite = num(usage.cacheWrite);
		const output = num(usage.output);
		const prompt = input + cacheRead + cacheWrite;
		if (!(prompt > 0)) return;
		const model = modelText(message);
		const at = nowMs(api ?? {});
		const prev = lastByChat.get(chat);
		const gap = prev ? String(Math.max(0, Math.round((at - prev.at) / 1000))) + "s" : "first";
		let drop = "";
		if (prev && prev.model !== model) drop = " cache-drop=model-changed";
		else if (prev && prev.prompt >= 4096 && cacheRead * 2 < prev.prompt) drop = " cache-drop=yes";
		const hit = Math.round((cacheRead / prompt) * 100);
		lastByChat.set(chat, { model, prompt, at });
		try {
			log(
				"provider-usage chat=" + clean(chat) + " model=" + model + " input=" + input + " cacheRead=" + cacheRead + " cacheWrite=" + cacheWrite + " output=" + output + " hit=" + hit + "% cost=" + costText(usage) + " gap=" + gap + drop,
			);
		} catch {
			// A throwing log sink must not lose the state update above or break the answer.
		}
	};
}

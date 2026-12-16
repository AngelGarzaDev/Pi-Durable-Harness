// Arch F PR4-4: transport-only client for the GitHub REST API (api.github.com).
// Returns the raw Response untouched: callers keep their divergent handling
// (status-specific strings, token redaction, body slicing, confirmation
// checks, multi-step abort semantics) exactly as before. The client adds
// only auth/accept/user-agent headers, a JSON content-type default for
// bodied calls, base-URL joining, and redirect:"error" (forced, matching
// every pre-existing call site). It adds no timeout and never throws on !ok
// — a network reject propagates to the caller, whose existing catch (or
// lack of one) applies unchanged.
export type GithubClientOptions = {
	getToken: () => string;
	fetchImpl?: typeof fetch;
	baseUrl?: string;
};

// HeadersInit may be a plain object, a Headers instance, or [name, value][]
// pairs; normalize all three so caller headers (e.g. x-confine) never drop.
function toHeaderRecord(headers: HeadersInit | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	if (!headers) return out;
	if (Array.isArray(headers)) {
		for (const [name, value] of headers) out[name] = value;
		return out;
	}
	const maybeForEach = headers as { forEach?: unknown };
	if (typeof maybeForEach.forEach === "function") {
		(headers as Headers).forEach((value, name) => { out[name] = value; });
		return out;
	}
	return { ...(headers as Record<string, string>) };
}

export class GithubClient {
	private readonly baseUrl: string;
	private readonly getToken: () => string;
	private readonly fetchImpl: typeof fetch;

	constructor(opts: GithubClientOptions) {
		this.baseUrl = (opts.baseUrl ?? "https://api.github.com").replace(/\/+$/, "");
		this.getToken = opts.getToken;
		this.fetchImpl = opts.fetchImpl ?? fetch;
	}

	request(path: string, init?: RequestInit): Promise<Response> {
		const headers: Record<string, string> = toHeaderRecord(init?.headers);
		for (const key of Object.keys(headers)) if (key.toLowerCase() === "authorization") delete headers[key];
		headers.authorization = `Bearer ${this.getToken()}`;
		const has = (name: string) => Object.keys(headers).some((key) => key.toLowerCase() === name);
		if (!has("accept")) headers.accept = "application/vnd.github+json";
		if (!has("user-agent")) headers["user-agent"] = "pi-durable-web";
		if (init?.body !== undefined && init.body !== null && !has("content-type")) headers["content-type"] = "application/json";
		return this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers, redirect: "error" });
	}
}

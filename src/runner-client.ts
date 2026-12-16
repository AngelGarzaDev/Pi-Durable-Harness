// Arch F PR4-1: transport-only client for the runner HTTP API (/v1/*).
// Returns the raw Response untouched: callers keep their divergent handling
// (ok-checks, streaming, timeouts, error strings) exactly as before. The
// client adds only the Bearer credential, a JSON content-type default for
// string bodies, and base-URL joining. It sets no redirect (runner sites
// follow redirects by default today; redirect:"error" is GithubClient-only),
// adds no timeout, and never throws on !ok — a network reject propagates.
export type RunnerClientOptions = {
	baseUrl: string;
	token: string;
	fetchImpl?: typeof fetch;
};

// RequestInit plus undici's duplex flag (needed for streaming request bodies
// such as the upload route's Readable.toWeb(...) body on Node fetch).
export type RunnerRequestInit = RequestInit & { duplex?: string };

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

export class RunnerClient {
	private readonly baseUrl: string;
	private readonly token: string;
	private readonly fetchImpl: typeof fetch;

	constructor(opts: RunnerClientOptions) {
		this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
		this.token = opts.token;
		this.fetchImpl = opts.fetchImpl ?? fetch;
	}

	request(path: string, init?: RunnerRequestInit): Promise<Response> {
		const headers: Record<string, string> = toHeaderRecord(init?.headers);
		for (const key of Object.keys(headers)) if (key.toLowerCase() === "authorization") delete headers[key];
		headers.authorization = `Bearer ${this.token}`;
		const hasContentType = Object.keys(headers).some((key) => key.toLowerCase() === "content-type");
		if (typeof init?.body === "string" && !hasContentType) headers["content-type"] = "application/json";
		return this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers });
	}
}

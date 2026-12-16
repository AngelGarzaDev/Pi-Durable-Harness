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
		const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) };
		for (const key of Object.keys(headers)) if (key.toLowerCase() === "authorization") delete headers[key];
		headers.authorization = `Bearer ${this.token}`;
		const hasContentType = Object.keys(headers).some((key) => key.toLowerCase() === "content-type");
		if (typeof init?.body === "string" && !hasContentType) headers["content-type"] = "application/json";
		return this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers });
	}
}

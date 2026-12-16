// The web search built-in: Pi's pi-web-access package run as an MCP server ("web"), so the model gets
// web_search, fetch_content, get_search_content and source_check as mcp__web__<tool>.
// Phase 2 (one execution path; report Change 9): it is a RUNNER built-in (runner:true), like REA — the runner
// resolves the installed pi-web-access package (the "pi-web-access" command sentinel, see runner/mcp.ts) and
// runs it inside the bwrap sandbox, with internet through the egress container. It no longer runs as a child
// process in the app container next to the master key. Its settings and caches live in the sandbox's tmpfs
// /tmp/web-access-home (PI_CODING_AGENT_DIR / PI_WEB_ACCESS_CACHE_ROOT below); an optional search API key can
// be passed as server environment. See docs/agents/NOTES.md.
import type { BuiltinServer } from "./mcp.js";

export const WEB_SEARCH_SERVER = "web";

export function webSearchServer(): BuiltinServer {
	return {
		name: WEB_SEARCH_SERVER,
		// Sentinel command: runner/mcp.ts resolves it to the runner's installed pi-web-access entry point.
		command: "pi-web-access",
		args: [],
		env: {
			PATH: "/usr/local/bin:/usr/bin:/bin",
			HOME: "/tmp/web-access-home",
			PI_CODING_AGENT_DIR: "/tmp/web-access-home",
			PI_WEB_ACCESS_CACHE_ROOT: "/tmp/web-access-home/cache",
		},
		description: "Web search and page fetch (Pi's pi-web-access, runs in the runner)",
		runner: true,
		// Web search/fetch is internet by design: through the egress filter in the runner sandbox.
		internet: true,
	};
}

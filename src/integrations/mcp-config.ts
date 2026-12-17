import { existsSync, readFileSync } from "node:fs";
import { writeJsonAtomic } from "../lib/json-file.js";
import { validateMcpServerConfig, type McpServerConfig } from "@earendil-works/pi-mcp";

// MCP servers configured for this app, in DATA_DIR/mcp.json, using Pi's `mcpServers` shape.
// Stdio entries (command) run in the runner container; http entries (url) run in the app container.
export const SERVER_NAME = /^[A-Za-z0-9_-]{1,40}$/;

export type McpEntry = { name: string; config: McpServerConfig & Record<string, unknown> };
export type McpConfigFile = { mcpServers: Record<string, Record<string, unknown>> };

// Validates one named entry. Returns the parsed config or a human-readable error.
export function checkServer(name: string, raw: unknown): { entry: McpEntry } | { error: string } {
	if (!SERVER_NAME.test(name)) return { error: `Server name "${name}" may use only letters, digits, - and _ (max 40).` };
	if (typeof raw !== "object" || raw === null) return { error: `Server "${name}" must be an object.` };
	const obj = raw as Record<string, unknown>;
	const hasCommand = "command" in obj;
	const hasUrl = "url" in obj;
	if (hasCommand === hasUrl) return { error: `Server "${name}" needs exactly one of "command" (local program) or "url" (remote).` };
	if ("internet" in obj && typeof obj.internet !== "boolean") return { error: `Server "${name}": internet must be true or false.` };
	if (hasUrl && obj.internet === true) return { error: `Server "${name}": internet applies only to local programs (command), not remote URLs.` };
	if ("exposure" in obj && obj.exposure !== "direct" && obj.exposure !== "hidden" && obj.exposure !== "deferred") return { error: `Server "${name}": exposure must be "direct", "hidden" or "deferred".` };
	const result = validateMcpServerConfig(name, raw);
	if (result.kind === "invalid") return { error: `Server "${name}": ${result.error}` };
	return { entry: { name, config: result.config } };
}

// The guarded read shared by the reader and the writers: a missing file is an empty server set,
// corrupt JSON or a wrong shape is an error string (never a throw), so add/remove fail cleanly.
function readServers(path: string): { servers: McpConfigFile["mcpServers"] } | { error: string } {
	if (!existsSync(path)) return { servers: {} };
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (err) {
		return { error: `mcp.json is not valid JSON: ${(err as Error).message}` };
	}
	const servers = (parsed as McpConfigFile)?.mcpServers;
	if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
		return { error: 'mcp.json must have an "mcpServers" object.' };
	}
	return { servers };
}

export function readMcpConfig(path: string): { entries: McpEntry[]; errors: string[] } {
	const read = readServers(path);
	if ("error" in read) return { entries: [], errors: [read.error] };
	const servers = read.servers;
	const entries: McpEntry[] = [];
	const errors: string[] = [];
	for (const [name, raw] of Object.entries(servers)) {
		const checked = checkServer(name, raw);
		if ("error" in checked) errors.push(checked.error);
		else entries.push(checked.entry);
	}
	return { entries, errors };
}

// Writes the whole file atomically (tmp file + rename). Caller validates first.
export function writeMcpConfig(path: string, servers: Record<string, Record<string, unknown>>): void {
	writeJsonAtomic(path, { mcpServers: servers }, { mode: 0o600, newline: true, mkdir: true });
}

// Adds or replaces one entry. Duplicate names replace the old entry only when replace is true.
export function addServer(path: string, name: string, raw: unknown, replace = false): string | undefined {
	const checked = checkServer(name, raw);
	if ("error" in checked) return checked.error;
	const read = readServers(path);
	if ("error" in read) return read.error;
	const current = read.servers;
	if (name in current && !replace) return `A server named "${name}" already exists.`;
	writeMcpConfig(path, { ...current, [name]: raw as Record<string, unknown> });
	return undefined;
}

export function removeServer(path: string, name: string): string | undefined {
	const read = readServers(path);
	if ("error" in read) return read.error;
	const current = read.servers;
	if (!(name in current)) return `No server named "${name}".`;
	const { [name]: _gone, ...rest } = current;
	writeMcpConfig(path, rest);
	return undefined;
}

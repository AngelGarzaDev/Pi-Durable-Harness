// Stdio MCP probe for the sandbox tests. Tool "connect" tries a TCP connection to env PROBE_HOST:PROBE_PORT and
// reports whether it worked. Tool "read" reports whether the file at `path` can be read.
import { createInterface } from "node:readline";
import { connect } from "node:net";
import { readFileSync } from "node:fs";

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const tools = [
	{ name: "connect", description: "Tries a TCP connection", inputSchema: { type: "object", properties: {} } },
	{ name: "read", description: "Tries to read a file", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
];
const text = (t) => ({ content: [{ type: "text", text: t }] });

createInterface({ input: process.stdin }).on("line", (line) => {
	const msg = JSON.parse(line);
	if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "probe-fixture", version: "1.0.0" } } });
	if (msg.method === "tools/list") return send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
	if (msg.method === "tools/call") {
		const name = msg.params?.name;
		if (name === "connect") {
			const sock = connect({ host: process.env.PROBE_HOST, port: Number(process.env.PROBE_PORT) });
			const done = (r) => { sock.destroy(); send({ jsonrpc: "2.0", id: msg.id, result: text(r) }); };
			sock.setTimeout(2000, () => done("timeout"));
			sock.once("connect", () => done("connected"));
			sock.once("error", (e) => done(`error ${e.code}`));
			return;
		}
		if (name === "read") {
			let out;
			try { readFileSync(msg.params.arguments.path); out = "readable"; } catch (e) { out = `error ${e.code}`; }
			return send({ jsonrpc: "2.0", id: msg.id, result: text(out) });
		}
	}
	if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "unknown" } });
});

// The egress service (simplification report Phase 1): the one network filter for all agent traffic.
// Runner sandboxes reach it through the runner's unix-socket relay (runner/egress.ts startEgressRelay);
// Chrome reaches it directly as its proxy. It holds no secrets and no workspace. Decisions are logged
// one line each to stdout. EGRESS_ALLOW_CIDRS (comma-separated ip/prefix) is the boot-time way in for
// non-public addresses, e.g. a home-LAN range the owner deliberately allows; once the owner saves
// ranges in the GUI, EGRESS_ALLOW_FILE (written by the app on the shared egress-allow volume) takes
// precedence and is polled here for hot updates.
import { egressServer, EGRESS_PORT, parseAllowCidrs, startAllowFilePoll, type AllowList } from "../runner/egress.js";
import { readFileSync } from "node:fs";

const PORT = Number(process.env.EGRESS_PORT ?? EGRESS_PORT);
const HOST = process.env.EGRESS_HOST ?? "0.0.0.0";

let server: ReturnType<typeof egressServer>;
try {
	const allowFile = process.env.EGRESS_ALLOW_FILE;
	let fileContent: string | undefined;
	let bootAllow: AllowList | undefined;
	let fileOk = false;
	if (allowFile) {
		try {
			fileContent = readFileSync(allowFile, "utf8");
		} catch {
			fileContent = undefined;
		}
		if (fileContent !== undefined) {
			try {
				bootAllow = parseAllowCidrs(fileContent);
				fileOk = true;
			} catch (error) {
				console.error("egress: ignoring invalid allow file at boot: " + (error instanceof Error ? error.message : String(error)));
			}
		}
	}
	if (!fileOk) bootAllow = parseAllowCidrs(process.env.EGRESS_ALLOW_CIDRS);
	const holder: { current: AllowList | undefined } = { current: bootAllow };
	server = egressServer({
		allowRef: holder,
		log: (line) => console.log(line),
	});
	if (allowFile) startAllowFilePoll({ path: allowFile, holder, initialContent: fileContent, log: (line) => console.log(line) });
} catch (error) {
	console.error(`egress: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
}
server.listen(PORT, HOST, () => console.log(`egress listening on ${HOST}:${PORT}`));

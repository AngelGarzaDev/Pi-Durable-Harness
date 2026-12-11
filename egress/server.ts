// The egress service (simplification report Phase 1): the one network filter for all agent traffic.
// Runner sandboxes reach it through the runner's unix-socket relay (runner/egress.ts startEgressRelay);
// Chrome reaches it directly as its proxy. It holds no secrets and no workspace. Decisions are logged
// one line each to stdout. EGRESS_ALLOW_CIDRS (comma-separated ip/prefix) is the only way in for
// non-public addresses, e.g. a home-LAN range the owner deliberately allows.
import { egressServer, EGRESS_PORT } from "../runner/egress.js";

const PORT = Number(process.env.EGRESS_PORT ?? EGRESS_PORT);
const HOST = process.env.EGRESS_HOST ?? "0.0.0.0";

let server: ReturnType<typeof egressServer>;
try {
	server = egressServer({
		allowCidrs: process.env.EGRESS_ALLOW_CIDRS,
		log: (line) => console.log(line),
	});
} catch (error) {
	console.error(`egress: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
}
server.listen(PORT, HOST, () => console.log(`egress listening on ${HOST}:${PORT}`));

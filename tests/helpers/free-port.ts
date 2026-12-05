// freePort: asks the OS for a port that is free right now. Tests run in parallel files, so fixed or
// random ranges collided (EADDRINUSE, and a health check that passed against the wrong server).
import { createServer } from "node:net";

export function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = createServer();
		srv.unref();
		srv.on("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const addr = srv.address();
			srv.close(() => (typeof addr === "object" && addr ? resolve(addr.port) : reject(new Error("no port"))));
		});
	});
}

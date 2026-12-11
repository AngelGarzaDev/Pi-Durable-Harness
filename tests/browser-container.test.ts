// Browser in its own container: deployment shape + endpoint guards (no Chrome, no docker needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

test("Dockerfile has a browser stage with pinned Chrome and the runner stage has no Chrome install", () => {
	const df = read("Dockerfile");
	assert.match(df, /FROM deps AS browser/);
	assert.match(df, /AGENT_BROWSER_VERSION=0\.43\.0/);
	assert.match(df, /CHROME_VERSION=158\.0\.8127\.107/);
	assert.match(df, /browser\/server\.ts/);
	const browserStage = df.slice(df.indexOf("FROM deps AS browser"));
	assert.match(browserStage, /ca-certificates/, "browser stage needs ca-certificates for curl https (curl 77 without it)");
	const runnerStage = df.slice(df.indexOf("FROM deps AS runner"), df.indexOf("FROM deps AS browser"));
	assert.doesNotMatch(runnerStage, /chrome-linux64/, "runner image must not contain Chrome");
	assert.doesNotMatch(runnerStage, /agent-browser.*tgz/, "runner image must not contain agent-browser");
});

test("compose dev and prod both define a hardened browser service on the private network with browser_token (Phase 1)", () => {
	for (const file of ["compose.yaml", "deploy/production/compose.yaml"]) {
		const c = read(file);
		assert.match(c, /target: browser/, file);
		assert.match(c, /networks: \[private\]/, file + ": browser has no bridge of its own");
		assert.match(c, /EGRESS_PROXY_URL: http:\/\/egress:3128/, file + ": Chrome is launched through the egress service");
		assert.doesNotMatch(c, /browser-net/, file + ": browser-net was replaced by private + egress");
		assert.match(c, /browser_token/, file);
		assert.match(c, /read_only: true/, file);
		assert.match(c, /cap_drop: \[ALL\]/, file);
		assert.match(c, /BROWSER_URL: http:\/\/browser:7000/, file);
		// browser service must not mount the workspace volume or publish ports
		const svc = c.indexOf("\n  browser:\n");
		assert.ok(svc > 0, file + ": browser service block found");
		const browserBlock = c.slice(svc, c.indexOf("\n  egress:\n", svc));
		assert.doesNotMatch(browserBlock, /workspace/, file + ": browser has no workspace volume");
		assert.doesNotMatch(browserBlock, /ports:/, file + ": browser publishes no ports");
	}
});

test("setup-secrets creates browser_token and preflight reads secrets from compose", () => {
	assert.match(read("scripts/setup-secrets.sh"), /browser_token/);
	const pre = read("scripts/preflight.sh");
	assert.ok(pre.includes("compose.yaml") || pre.includes("secrets"), "preflight checks compose secrets");
});

test("browser/server.ts revalidates args and requires the token for /v1/browser", () => {
	const s = read("browser/server.ts");
	assert.match(s, /checkBrowserArgs/);
	assert.match(s, /bearerMatches/);
	assert.match(s, /\/v1\/browser/);
	assert.match(s, /safeRelativePath/);
});

test("runner/server.ts no longer refuses confined chats for the browser", () => {
	const s = read("runner/server.ts");
	assert.doesNotMatch(s, /not available in confined chats/, "confined refusal removed");
	assert.match(s, /browserViaService/);
	assert.match(s, /BROWSER_URL/);
});

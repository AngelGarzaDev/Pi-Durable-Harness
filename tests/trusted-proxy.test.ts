// Post-merge review #4/#5: Caddy must receive PDW_DOMAIN in ITS environment, and the app's login
// rate limits may believe X-Forwarded-For only from the trusted proxy peer (Caddy's pinned edge
// address) — never from a direct client that can spoof the header per attempt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { clientIp, normalizeIp } from "../src/client-ip.js";
import { loadConfig } from "../src/config.js";

const TRUSTED = ["172.31.254.10"];

test("clientIp: a direct (untrusted) peer cannot spoof its rate-limit bucket", () => {
	assert.equal(clientIp("203.0.113.9", "198.51.100.7", true, TRUSTED), "203.0.113.9");
	assert.equal(clientIp("192.168.1.50", "1.2.3.4, 5.6.7.8", true, TRUSTED), "192.168.1.50");
});

test("clientIp: the trusted proxy peer's first forwarded address is believed", () => {
	assert.equal(clientIp("172.31.254.10", "198.51.100.7, 10.0.0.1", true, TRUSTED), "198.51.100.7");
	assert.equal(clientIp("::ffff:172.31.254.10", "198.51.100.7", true, TRUSTED), "198.51.100.7");
});

test("clientIp: no opt-in or empty trusted list means the header is ignored", () => {
	assert.equal(clientIp("172.31.254.10", "198.51.100.7", false, TRUSTED), "172.31.254.10");
	assert.equal(clientIp("172.31.254.10", "198.51.100.7", true, []), "172.31.254.10");
});

test("clientIp: malformed forwarded values fall back to the peer", () => {
	assert.equal(clientIp("172.31.254.10", "not-an-ip!", true, TRUSTED), "172.31.254.10");
	assert.equal(clientIp("172.31.254.10", "", true, TRUSTED), "172.31.254.10");
	assert.equal(clientIp(undefined, undefined, true, TRUSTED), "unknown");
	assert.equal(normalizeIp("::ffff:10.0.0.1"), "10.0.0.1");
});

test("config: TRUSTED_PROXY_IPS parses, trims, unmaps and rejects junk", () => {
	const cfg = loadConfig({ TRUST_PROXY: "1", TRUSTED_PROXY_IPS: " 172.31.254.10, ::ffff:10.0.0.1 , bogus!! " });
	assert.equal(cfg.trustProxy, true);
	assert.deepEqual(cfg.trustedProxyIps, ["172.31.254.10", "10.0.0.1"]);
	assert.deepEqual(loadConfig({}).trustedProxyIps, []);
});

test("compose: Caddy gets PDW_DOMAIN and a pinned edge address the app trusts by default", () => {
	const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
	const compose = readFileSync(join(repoRoot, "compose.yaml"), "utf8");
	assert.match(compose, /PDW_DOMAIN: "\$\{PDW_DOMAIN:-localhost\}"/, "caddy service passes PDW_DOMAIN into its own environment");
	assert.match(compose, /ipv4_address: 172\.31\.254\.10/, "caddy keeps a static edge address");
	assert.match(compose, /subnet: 172\.31\.254\.0\/24/, "edge subnet is pinned for the static address");
	assert.match(compose, /TRUSTED_PROXY_IPS: "\$\{TRUSTED_PROXY_IPS:-172\.31\.254\.10\}"/, "app defaults its trusted proxy list to Caddy's address");
});

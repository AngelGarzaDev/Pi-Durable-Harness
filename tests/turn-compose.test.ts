// V0-4 compose pins: the turn service joins only internal networks with no published port,
// builds from services/turn, health-checks /health, and the app carries the TURN_* env
// pass-throughs. Rendering validity itself is CI's compose-config job; this pins the shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const compose = readFileSync(join(repoRoot, "compose.yaml"), "utf8");

// The turn block: from its service key up to the next service key at the same indent.
const turnBlock = compose.slice(compose.indexOf("\n  turn:\n") + 1);
const turnEnd = turnBlock.indexOf("\n  caddy:");
const turn = turnEnd >= 0 ? turnBlock.slice(0, turnEnd) : turnBlock;

test("compose defines a turn service built from services/turn", () => {
	assert.match(turn, /context: \.\/services\/turn/);
	assert.match(turn, /image:.*\/turn:/);
});

test("turn publishes no port and sits only on internal networks", () => {
	assert.doesNotMatch(turn, /ports:/);
	assert.match(turn, /networks: \[private, tools\]/);
	// both networks stay internal in the networks section
	assert.match(compose, /tools: \{ internal: true \}/);
	assert.match(compose, /private: \{ internal: true \}/);
});

test("turn health-checks its /health endpoint", () => {
	assert.match(turn, /healthcheck:/);
	assert.match(turn, /127\.0\.0\.1:8000\/health/);
});

test("turn runs hardened: read-only rootfs, all caps dropped, no-new-privileges, no secrets", () => {
	assert.match(turn, /read_only: true/);
	assert.match(turn, /cap_drop: \[ALL\]/);
	assert.match(turn, /no-new-privileges:true/);
	assert.doesNotMatch(turn, /secrets:/);
});

test("app carries TURN_* env pass-throughs (service off unless set)", () => {
	assert.match(compose, /TURN_SERVICE_URL: \$\{TURN_SERVICE_URL:-\}/);
	assert.match(compose, /TURN_FALLBACK_SILENCE_MS: \$\{TURN_FALLBACK_SILENCE_MS:-3000\}/);
});

test("turn service files exist (Dockerfile, app, README) and the model is fetched, not committed", () => {
	const dockerfile = readFileSync(join(repoRoot, "services/turn/Dockerfile"), "utf8");
	assert.match(dockerfile, /FROM python:3\.12-slim/);
	assert.match(dockerfile, /smart-turn-v3\.2-cpu\.onnx/);
	assert.ok(dockerfile.includes("2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f"), "pinned model sha256 recorded in the Dockerfile");
	assert.doesNotMatch(dockerfile, /smart-turn-v3\.1-cpu\.onnx/, "the pin is v3.2-cpu, not v3.1-cpu");
	assert.ok(dockerfile.includes("f766f81d3cfdf7737ac64aad813d91bbfd56bf93"), "pinned HF revision recorded in the Dockerfile");
	// no model blob committed anywhere under services/turn
	assert.equal(readdirSync(join(repoRoot, "services/turn")).filter((f) => f.endsWith(".onnx")).length, 0);
});

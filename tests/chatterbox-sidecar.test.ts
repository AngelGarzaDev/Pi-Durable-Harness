// Pins for the bundled original-Chatterbox TTS sidecar (services/chatterbox): the compose
// service stays profile-gated and internal-only, and the server keeps its OpenAI-shaped API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const compose = readFileSync(join(root, "compose.yaml"), "utf8");
const dockerfile = readFileSync(join(root, "services/chatterbox/Dockerfile"), "utf8");
const appPy = readFileSync(join(root, "services/chatterbox/app.py"), "utf8");
const requirements = readFileSync(join(root, "services/chatterbox/requirements.txt"), "utf8");

function serviceBlock(name: string): string {
	const start = compose.indexOf("\n  " + name + ":");
	assert.ok(start >= 0, "compose has a " + name + " service");
	const rest = compose.slice(start + 1);
	const next = rest.slice(1).search(/\n  [a-z][a-z0-9-]*:\n/);
	return next >= 0 ? rest.slice(0, next + 1) : rest;
}

test("compose: the chatterbox sidecar is profile-gated, internal-only, and voice-persisted", () => {
	const block = serviceBlock("chatterbox");
	assert.match(block, /build:\s*\n\s*context:\s*\.\/services\/chatterbox/, "builds from services/chatterbox");
	assert.ok(/profiles:[\s\S]{0,60}chatterbox/.test(block), "only runs under the chatterbox profile");
	assert.match(block, /chatterbox-voices:\/voices/, "enrolled voices persist in the named volume");
	assert.match(block, /networks:\s*\[tts\]/, "reachable from the app on the tts network only (the runner cannot reach it)");
	assert.doesNotMatch(block, /^\s+ports:/m, "no host ports are published");
	assert.match(compose, /^  chatterbox-voices:/m, "the top-level voices volume exists");
	assert.match(compose, /^  tts:\s*\{ internal: true \}/m, "the top-level tts network is internal");
});

test("sidecar image: python 3.11 slim running app.py", () => {
	assert.match(dockerfile, /^FROM python:3\.11-slim$/m);
	assert.match(dockerfile, /CMD \["python3", "app\.py"\]/);
	assert.ok(dockerfile.includes("HF_HOME=/opt/hf-cache"), "the weights cache lives in the baked image layer");
	assert.ok(dockerfile.includes("from_pretrained(device='cpu')"), "model weights are baked at build time (runtime has no egress)");
});

test("sidecar server: health, voice enrolment, and OpenAI-shaped speech endpoints", () => {
	assert.ok(appPy.includes("/v1/audio/speech"), "OpenAI-shaped speech endpoint the app already calls");
	assert.ok(appPy.includes("/voices"), "voice enrolment endpoints");
	assert.ok(appPy.includes("/health"), "health endpoint for the compose healthcheck");
	assert.ok(appPy.includes("ChatterboxTTS.from_pretrained"), "loads the original Chatterbox model");
	assert.ok(/SAMPLE_RATE\s*=\s*24000/.test(appPy), "24 kHz output matches the app's strict WAV parser");
	assert.ok(requirements.includes("chatterbox-tts"), "the model library is installed");
	assert.ok(requirements.includes("librosa"), "librosa is a declared direct dependency");
	assert.ok(requirements.includes("numpy"), "numpy is a declared direct dependency");
	assert.ok(appPy.includes("isinstance(payload, dict)"), "non-object JSON bodies are rejected, not crashed on");
});

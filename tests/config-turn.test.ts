// TURN_* settings (V0-4): TURN_SERVICE_URL follows the AUDIO_* pattern (empty = off) and
// TURN_FALLBACK_SILENCE_MS defaults to the 3000 ms total-quiet cap; unparsable values fall back
// to the default instead of propagating NaN into endpointing timers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";

test("TURN_* defaults: service off, fallback silence 3000ms", () => {
	const config = loadConfig({});
	assert.equal(config.turnServiceUrl, "");
	assert.equal(config.turnFallbackSilenceMs, 3000);
});

test("B2: VOICE_INTERRUPT_MODE defaults to stop; only the exact steer token selects steer", () => {
	assert.equal(loadConfig({}).voiceInterruptMode, "stop");
	assert.equal(loadConfig({ VOICE_INTERRUPT_MODE: "steer" }).voiceInterruptMode, "steer");
	assert.equal(loadConfig({ VOICE_INTERRUPT_MODE: " steer " }).voiceInterruptMode, "steer");
	for (const bad of ["", "stop", "STEER", "steerNow", "1"]) {
		assert.equal(loadConfig({ VOICE_INTERRUPT_MODE: bad }).voiceInterruptMode, "stop", "value: " + JSON.stringify(bad));
	}
});

test("TURN_SERVICE_URL is taken trimmed like the AUDIO_* URLs", () => {
	const config = loadConfig({ TURN_SERVICE_URL: "  http://turn:8000  " });
	assert.equal(config.turnServiceUrl, "http://turn:8000");
});

test("TURN_FALLBACK_SILENCE_MS parses a non-negative whole number of ms", () => {
	assert.equal(loadConfig({ TURN_FALLBACK_SILENCE_MS: "1500" }).turnFallbackSilenceMs, 1500);
	assert.equal(loadConfig({ TURN_FALLBACK_SILENCE_MS: " 250 " }).turnFallbackSilenceMs, 250);
	assert.equal(loadConfig({ TURN_FALLBACK_SILENCE_MS: "0" }).turnFallbackSilenceMs, 0);
});

test("TURN_FALLBACK_SILENCE_MS accepts 60000 but not above", () => {
	assert.equal(loadConfig({ TURN_FALLBACK_SILENCE_MS: "60000" }).turnFallbackSilenceMs, 60000);
	assert.equal(loadConfig({ TURN_FALLBACK_SILENCE_MS: "60001" }).turnFallbackSilenceMs, 3000);
});

test("TURN_FALLBACK_SILENCE_MS falls back to 3000 for empty, non-numeric, negative or fractional values", () => {
	for (const bad of ["", "   ", "abc", "-1", "1.5", "3000ms", "1e3", "0x10", "999999999999999999999"]) {
		assert.equal(loadConfig({ TURN_FALLBACK_SILENCE_MS: bad }).turnFallbackSilenceMs, 3000, "value: " + JSON.stringify(bad));
	}
});

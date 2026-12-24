// Voice debug capture (VF3): opt-in, per-load, in-memory diagnostics for the
// hands-free voice loop. Nothing is recorded until the owner turns capture on
// with the Debug button; turning it off clears everything. Captured events and
// audio never leave this page except through the Debug bundle download the
// owner clicks. This module is pure (no DOM, no network, no storage) so the
// retention and bundle rules unit-test in Node; app.js owns the buttons and
// the download, and the voice modules feed it through an optional debug dep.

import { encodeWav } from "../views/voice-view.js";

const MAX_EVENTS = 2000;
const MAX_TURNS = 10;
const MAX_AGE_MS = 5 * 60 * 1000;
const MAX_BYTES = 20 * 1024 * 1024;
const ERROR_TEXT_MAX = 200;
const DROP_KEYS = new Set([
	"pendingautotext", "pendingtext", "transcript", "content", "token", "secret",
	"password", "apikey", "api_key", "authorization", "cookie", "audio", "samples",
]);
const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(bytes) {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function cleanText(value, max) {
	if (typeof value !== "string") return undefined;
	let out = "";
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		out += code < 32 || code === 127 ? " " : value[i];
	}
	const cleaned = out.trim().slice(0, max);
	return cleaned || undefined;
}

function sanitizeData(data) {
	const out = {};
	if (!data || typeof data !== "object") return out;
	for (const rawKey of Object.keys(data)) {
		const key = cleanText(rawKey, 60);
		if (!key || DROP_KEYS.has(key.toLowerCase())) continue;
		const value = data[rawKey];
		if (typeof value === "string") {
			const cleaned = cleanText(value, ERROR_TEXT_MAX);
			if (cleaned !== undefined) out[key] = cleaned;
		} else if (typeof value === "boolean") out[key] = value;
		else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
		else if (value === null) out[key] = null;
	}
	return out;
}

function writeAscii(view, offset, text) {
	for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

function wavFromInt16(samples, rate) {
	const bytes = new Uint8Array(44 + samples.length * 2);
	const view = new DataView(bytes.buffer);
	writeAscii(view, 0, "RIFF");
	view.setUint32(4, 36 + samples.length * 2, true);
	writeAscii(view, 8, "WAVE");
	writeAscii(view, 12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, rate, true);
	view.setUint32(28, rate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeAscii(view, 36, "data");
	view.setUint32(40, samples.length * 2, true);
	for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i], true);
	return bytes;
}

function concatFloat(chunks) {
	let total = 0;
	for (const chunk of chunks) total += chunk.length;
	const out = new Float32Array(total);
	let offset = 0;
	for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
	return out;
}

function concatInt16(chunks) {
	let total = 0;
	for (const chunk of chunks) total += chunk.length;
	const out = new Int16Array(total);
	let offset = 0;
	for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
	return out;
}

function dosDateTime(ms) {
	const d = new Date(ms);
	const year = Math.max(1980, d.getFullYear());
	return {
		time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
		date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
	};
}

function pad2(n) { return String(n).padStart(2, "0"); }

function stamp(ms) {
	const d = new Date(ms);
	return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate()) + "-" + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}

// Minimal ZIP with stored (method 0) entries: no compression library needed.
function zipStore(files, atMs) {
	const { time, date } = dosDateTime(atMs);
	let total = 22;
	for (const file of files) total += 30 + file.name.length + file.bytes.length + 46 + file.name.length;
	const out = new Uint8Array(total);
	const view = new DataView(out.buffer);
	let offset = 0;
	const central = [];
	for (const file of files) {
		const crc = crc32(file.bytes);
		const localOffset = offset;
		view.setUint32(offset, 0x04034b50, true);
		view.setUint16(offset + 4, 20, true);
		view.setUint16(offset + 6, 0, true);
		view.setUint16(offset + 8, 0, true);
		view.setUint16(offset + 10, time, true);
		view.setUint16(offset + 12, date, true);
		view.setUint32(offset + 14, crc, true);
		view.setUint32(offset + 18, file.bytes.length, true);
		view.setUint32(offset + 22, file.bytes.length, true);
		view.setUint16(offset + 26, file.name.length, true);
		view.setUint16(offset + 28, 0, true);
		writeAscii(view, offset + 30, file.name);
		offset += 30 + file.name.length;
		out.set(file.bytes, offset);
		offset += file.bytes.length;
		central.push({ name: file.name, crc, size: file.bytes.length, localOffset });
	}
	const centralStart = offset;
	for (const entry of central) {
		view.setUint32(offset, 0x02014b50, true);
		view.setUint16(offset + 4, 20, true);
		view.setUint16(offset + 6, 20, true);
		view.setUint16(offset + 8, 0, true);
		view.setUint16(offset + 10, 0, true);
		view.setUint16(offset + 12, time, true);
		view.setUint16(offset + 14, date, true);
		view.setUint32(offset + 16, entry.crc, true);
		view.setUint32(offset + 20, entry.size, true);
		view.setUint32(offset + 24, entry.size, true);
		view.setUint16(offset + 28, entry.name.length, true);
		view.setUint16(offset + 30, 0, true);
		view.setUint16(offset + 32, 0, true);
		view.setUint16(offset + 34, 0, true);
		view.setUint16(offset + 36, 0, true);
		view.setUint32(offset + 38, 0, true);
		view.setUint32(offset + 42, entry.localOffset, true);
		writeAscii(view, offset + 46, entry.name);
		offset += 46 + entry.name.length;
	}
	const centralSize = offset - centralStart;
	view.setUint32(offset, 0x06054b50, true);
	view.setUint16(offset + 4, 0, true);
	view.setUint16(offset + 6, 0, true);
	view.setUint16(offset + 8, files.length, true);
	view.setUint16(offset + 10, files.length, true);
	view.setUint32(offset + 12, centralSize, true);
	view.setUint32(offset + 16, centralStart, true);
	view.setUint16(offset + 20, 0, true);
	offset += 22;
	return out.subarray(0, offset);
}

function replyName(key) {
	const clean = String(key).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	return "reply-" + (clean || "turn") + ".wav";
}

export function createDebugCapture(deps) {
	const now = deps && typeof deps.now === "function" ? deps.now : () => Date.now();
	let enabled = false;
	const events = [];
	let retained = [];
	const micInProgress = new Map();
	const replyInProgress = new Map();
	let clipSeq = 0;

	function record(type, data) {
		if (!enabled) return false;
		const cleanType = cleanText(type, 80);
		if (!cleanType) return false;
		events.push({ t: now(), type: cleanType, data: sanitizeData(data) });
		if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
		return true;
	}

	// Only safe scalar snapshot fields may ride along; never the pending texts.
	function snapshot(state) {
		const s = state && typeof state === "object" ? state : {};
		return {
			phase: typeof s.convoPhase === "string" ? s.convoPhase : null,
			convoOn: s.convoOn === true,
			gen: typeof s.convoGen === "number" ? s.convoGen : null,
			sttPending: s.sttPending === true,
			ttsPending: s.ttsPending === true,
			follow: typeof s.follow === "boolean" ? s.follow : null,
			wsReady: s.ws && typeof s.ws.readyState === "number" ? s.ws.readyState : null,
			replyPaused: s.replyEl ? s.replyEl.paused === true : null,
		};
	}

	function prune(list, atMs) {
		const sorted = [...list].sort((a, b) => (a.finalisedAt - b.finalisedAt) || (a.startedAt - b.startedAt));
		let out = sorted.filter((entry) => atMs - (entry.finalisedAt || entry.startedAt || atMs) <= MAX_AGE_MS); // age from finalisation (L2): a long turn that just finished is kept
		while (out.length > MAX_TURNS) out.shift();
		let total = out.reduce((sum, entry) => sum + (entry.byteEstimate || 0), 0);
		while (out.length && total > MAX_BYTES) {
			total -= out[0].byteEstimate || 0;
			out.shift();
		}
		return out;
	}

	function pruneInProgress(exclude) {
		// Bound orphaned in-progress turns (a reply path with no finalise hook):
		// idle-age first, then oldest last-touch over the count/byte caps. The entry
		// currently being noted is never evicted mid-note.
		const atMs = now();
		const entries = [];
		for (const prog of micInProgress.values()) entries.push({ kind: "mic", id: prog.turnId, prog });
		for (const prog of replyInProgress.values()) entries.push({ kind: "reply", id: prog.key, prog });
		const estimate = (entry) => (entry.kind === "mic" ? entry.prog.count * 4 : entry.prog.count * 2);
		const isExcluded = (entry) => exclude && entry.kind === exclude.kind && entry.id === exclude.id;
		const drop = (entry, reason) => {
			if (entry.kind === "mic") micInProgress.delete(entry.id); else replyInProgress.delete(entry.id);
			record("debug.evicted", { kind: entry.kind, id: String(entry.id), reason });
		};
		for (const entry of entries) {
			if (!isExcluded(entry) && atMs - (entry.prog.lastTouchAt || entry.prog.startedAt) > MAX_AGE_MS) drop(entry, "idle-age");
		}
		const alive = entries.filter((entry) => (entry.kind === "mic" ? micInProgress.has(entry.id) : replyInProgress.has(entry.id)));
		alive.sort((a, b) => (a.prog.lastTouchAt || a.prog.startedAt) - (b.prog.lastTouchAt || b.prog.startedAt));
		let total = alive.reduce((sum, entry) => sum + estimate(entry), 0);
		let aliveCount = alive.length;
		for (const entry of alive) {
			if (aliveCount <= MAX_TURNS && total <= MAX_BYTES) break;
			if (isExcluded(entry)) continue;
			drop(entry, "retention");
			aliveCount--;
			total -= estimate(entry);
		}
	}

	function setEnabled(on) {
		enabled = on === true;
		events.length = 0;
		retained = [];
		micInProgress.clear();
		replyInProgress.clear();
		if (enabled) record("debug.enabled", {});
		return enabled;
	}

	function toggle() {
		return setEnabled(!enabled);
	}

	function noteMicSamples(turnId, samples) {
		if (!enabled || typeof turnId !== "number" || !samples || typeof samples.length !== "number" || samples.length === 0) return false;
		pruneInProgress({ kind: "mic", id: turnId });
		let prog = micInProgress.get(turnId);
		if (!prog) {
			prog = { turnId, chunks: [], count: 0, startedAt: now(), lastTouchAt: now() };
			micInProgress.set(turnId, prog);
			record("mic.start", { turnId });
		}
		prog.chunks.push(Float32Array.from(samples));
		prog.count += samples.length;
		prog.lastTouchAt = now();
		return true;
	}

	function finaliseMicTurn(turnId, outcome) {
		if (!enabled) return false;
		const prog = micInProgress.get(turnId);
		if (!prog) return false;
		micInProgress.delete(turnId);
		const cleanOutcome = cleanText(String(outcome || "closed"), 40) || "closed";
		const at = now();
		retained.push({
			kind: "mic", name: "mic-" + turnId + ".wav", turnId, outcome: cleanOutcome,
			startedAt: prog.startedAt, finalisedAt: at, floatChunks: prog.chunks,
			samples: prog.count, byteEstimate: prog.count * 4, // Float32 chunks in RAM (L5), not the PCM16 bundle size
		});
		retained = prune(retained, at);
		record("mic.finalised", { turnId, outcome: cleanOutcome, samples: prog.count });
		return true;
	}

	function noteMicWav(bytes) {
		if (!enabled || !bytes || typeof bytes.length !== "number" || bytes.length === 0) return false;
		clipSeq++;
		const at = now();
		const copy = Uint8Array.from(bytes);
		retained.push({
			kind: "mic", name: "mic-clip-" + clipSeq + ".wav", turnId: null, clipSeq,
			outcome: "clip", startedAt: at, finalisedAt: at, wav: copy,
			samples: 0, byteEstimate: copy.length,
		});
		retained = prune(retained, at);
		record("mic.clip", { clipSeq, bytes: copy.length });
		return true;
	}

	function noteReplyPcm(key, pcm) {
		if (!enabled || typeof key !== "string" || !key || !pcm || typeof pcm.length !== "number" || pcm.length === 0) return false;
		pruneInProgress({ kind: "reply", id: key });
		let prog = replyInProgress.get(key);
		if (!prog) {
			prog = { key, chunks: [], count: 0, startedAt: now(), lastTouchAt: now() };
			replyInProgress.set(key, prog);
			record("reply.start", { key: cleanText(key, 80) });
		}
		prog.chunks.push(Int16Array.from(pcm));
		prog.count += pcm.length;
		prog.lastTouchAt = now();
		return true;
	}

	function finaliseReplyTurn(key, outcome) {
		if (!enabled) return false;
		const prog = replyInProgress.get(String(key));
		if (!prog) return false;
		replyInProgress.delete(String(key));
		const cleanOutcome = cleanText(String(outcome || "ended"), 40) || "ended";
		const at = now();
		retained.push({
			kind: "reply", name: replyName(key), key: String(key), turnId: null,
			outcome: cleanOutcome, startedAt: prog.startedAt, finalisedAt: at,
			intChunks: prog.chunks, samples: prog.count, byteEstimate: prog.count * 2,
		});
		retained = prune(retained, at);
		record("reply.finalised", { key: cleanText(String(key), 80), outcome: cleanOutcome, samples: prog.count });
		return true;
	}

	async function buildBundle() {
		const at = now();
		const flushed = [...retained];
		for (const prog of micInProgress.values()) {
			flushed.push({
				kind: "mic", name: "mic-" + prog.turnId + ".wav", turnId: prog.turnId,
				outcome: "in-progress", startedAt: prog.startedAt, finalisedAt: prog.lastTouchAt || prog.startedAt,
				floatChunks: prog.chunks, samples: prog.count, byteEstimate: prog.count * 4,
			});
		}
		for (const prog of replyInProgress.values()) {
			flushed.push({
				kind: "reply", name: replyName(prog.key), key: prog.key, turnId: null,
				outcome: "in-progress", startedAt: prog.startedAt, finalisedAt: prog.lastTouchAt || prog.startedAt,
				intChunks: prog.chunks, samples: prog.count, byteEstimate: prog.count * 2,
			});
		}
		const turns = prune(flushed, at);
		const used = new Set(["events.json"]);
		const turnFiles = [];
		const metas = [];
		for (const turn of turns) {
			let bytes;
			if (turn.wav) bytes = turn.wav;
			else if (turn.kind === "mic") bytes = new Uint8Array(await encodeWav(concatFloat(turn.floatChunks || []), 16000).arrayBuffer());
			else bytes = wavFromInt16(concatInt16(turn.intChunks || []), 24000);
			let name = turn.name;
			let suffix = 2;
			while (used.has(name)) { name = turn.name.replace(/.wav$/, "-" + suffix + ".wav"); suffix++; }
			used.add(name);
			turnFiles.push({ name, bytes });
			metas.push({
				file: name, kind: turn.kind, turnId: turn.turnId ?? null, key: turn.key ?? null,
				outcome: turn.outcome, startedAt: turn.startedAt, finalisedAt: turn.finalisedAt,
				samples: turn.samples || 0, bytes: bytes.length,
			});
		}
		const eventsDoc = {
			generatedAt: new Date(at).toISOString(),
			turns: metas,
			events: events.map((entry) => ({ t: entry.t, type: entry.type, data: entry.data })),
		};
		const files = [{ name: "events.json", bytes: new TextEncoder().encode(JSON.stringify(eventsDoc, null, 2)) }, ...turnFiles];
		const zip = zipStore(files, at);
		return { blob: new Blob([zip], { type: "application/zip" }), filename: "voice-debug-" + stamp(at) + ".zip" };
	}

	return {
		isEnabled: () => enabled,
		setEnabled,
		toggle,
		record,
		snapshot,
		noteMicSamples,
		finaliseMicTurn,
		noteMicWav,
		noteReplyPcm,
		finaliseReplyTurn,
		buildBundle,
	};
}

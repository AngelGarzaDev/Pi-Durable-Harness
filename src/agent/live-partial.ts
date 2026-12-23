// LS-1 (LIVE-STREAM): project the in-flight generation partial (pi.live docs) into the small
// {key, blocks} shape the view protocol forwards, so the browser can show thinking and reply
// text while it is being written. Pure and defensive like working.ts: docs arrive as JSON, and
// odd shapes degrade to null instead of throwing in the broadcast path.

import type { LiveBlock, LivePartial } from "../../shared/protocol.js";

const LIVE_CAP_CHARS = 64 * 1024;

type LiveDoc = {
	run?: { taskId?: unknown; id?: unknown } | null;
	generation?: { attempt?: unknown; message?: unknown } | null;
};

function liveDoc(docs: Record<string, unknown> | undefined): LiveDoc | undefined {
	const doc = docs?.["pi.live"];
	return doc && typeof doc === "object" ? (doc as LiveDoc) : undefined;
}

function textOf(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function idText(value: unknown): string {
	return typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) ? String(value) : "";
}

/**
 * The live partial for the view payload, or null when no generation is in flight (no pi.live.run,
 * or no generation.message with content). Tool-call blocks are excluded (the working detail already
 * covers the active tool); thinking and text blocks keep their order. Redacted thinking forwards
 * only the marker — never the opaque payload. Total text is front-capped at 64KB with a leading "…".
 *
 * Key identity: run task + generation attempt + message timestamp (per-request start). The LS-1
 * probe showed attempt alone is constant across a run's steps, so the timestamp separates steps;
 * the patch diff additionally resets on any shrink, count, or kind change. Residual window: a
 * same-millisecond step boundary whose per-block lengths all grew with identical kinds/count
 * could append display-only text grafted onto the previous step; it self-heals at the next
 * shrink/reset and at commit, and committed entries are never affected.
 */
export function livePartial(docs: Record<string, unknown> | undefined): LivePartial | null {
	const doc = liveDoc(docs);
	if (!doc?.run) return null;
	const gen = doc.generation;
	const message = gen?.message;
	if (!message || typeof message !== "object") return null;
	const content = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return null;
	const blocks: LiveBlock[] = [];
	for (const raw of content) {
		if (!raw || typeof raw !== "object") continue;
		const b = raw as { type?: unknown; text?: unknown; thinking?: unknown; redacted?: unknown };
		if (b.type === "thinking") {
			if (b.redacted === true) blocks.push({ kind: "thinking", text: "", redacted: true });
			else blocks.push({ kind: "thinking", text: textOf(b.thinking) || textOf(b.text) });
		} else if (b.type === "redacted_thinking") {
			blocks.push({ kind: "thinking", text: "", redacted: true });
		} else if (b.type === "text") {
			blocks.push({ kind: "text", text: textOf(b.text) });
		}
	}
	const total = blocks.reduce((n, b) => n + b.text.length, 0);
	// Once the cap engages the projection is a sliding suffix: the front is rewritten on every
	// advance, which a length-based append delta cannot express. The dropped-char count joins
	// the key below, so each capped advance is a key change and the patch diff ships a reset
	// carrying the whole (still ≤64KB) projection instead of corrupting/freezing the client.
	let cappedDrop = 0;
	if (total > LIVE_CAP_CHARS) {
		let drop = total - (LIVE_CAP_CHARS - 1);
		cappedDrop = drop;
		for (const b of blocks) {
			if (drop <= 0) break;
			const take = Math.min(drop, b.text.length);
			if (take > 0) {
				b.text = b.text.slice(take);
				drop -= take;
			}
		}
		const first = blocks.find((b) => b.text.length > 0) ?? blocks[0];
		if (first) first.text = "…" + first.text;
	}
	const runId = idText(doc.run.taskId) || idText(doc.run.id);
	const attempt = typeof gen?.attempt === "number" && Number.isFinite(gen.attempt) ? String(gen.attempt) : "";
	const timestamp = (message as { timestamp?: unknown }).timestamp;
	const key = [runId, attempt, idText(timestamp)].join(":") + (cappedDrop > 0 ? `~${cappedDrop}` : "");
	return { key, blocks };
}

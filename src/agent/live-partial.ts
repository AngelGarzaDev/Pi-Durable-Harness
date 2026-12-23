// LIVE-STREAM LS-1: pure projection of the in-flight generation partial — the "pi.live"
// conversation doc published while a run generates — into the wire shape full views carry
// as ViewMessage.live (shared/protocol.ts). Reads are structural over unknown docs
// (mirroring liveOf in src/voice/speaker.ts) so this stays robust across pi-durable point
// releases. Only text/thinking content is forwarded: never thinking signatures, text
// signatures, or tool-call arguments. Patch deltas for this value are LS-2.
import type { LivePartial, LivePartialBlock } from "../../shared/protocol.ts";

/** Byte cap on the combined projected block text; older text is dropped, tail kept. */
export const LIVE_PARTIAL_MAX_BYTES = 64 * 1024;

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

/**
 * Project conversation docs to the current live partial, or null when no generation is
 * in flight (no pi.live run, or no generation message yet). The key identifies one
 * generation attempt: run task id + attempt, falling back to the message timestamp when
 * the run carries no task id. Within one attempt the key is stable while blocks grow;
 * a new step/retry changes it (LS-2 reset rules rest on the faux findings in NOTES).
 * Tool-call and unknown blocks are excluded; empty text/thinking blocks are kept so
 * block indexes stay aligned with the partial's content order. Redacted thinking
 * projects to empty text (the "[Reasoning redacted]" placeholder is never forwarded).
 */
export function livePartial(docs: Record<string, unknown> | undefined | null): LivePartial | null {
	const live = asRecord(docs?.["pi.live"]);
	const run = asRecord(live?.run);
	if (!run) return null;
	const gen = asRecord(live?.generation);
	const msg = asRecord(gen?.message);
	if (!gen || !msg) return null;
	const content = msg.content;
	if (!Array.isArray(content)) return null;
	const blocks: LivePartialBlock[] = [];
	for (const raw of content) {
		const block = asRecord(raw);
		if (!block) continue;
		if (block.type === "text") {
			blocks.push({ kind: "text", text: typeof block.text === "string" ? block.text : "" });
		} else if (block.type === "thinking") {
			const text = typeof block.thinking === "string" ? block.thinking : typeof block.text === "string" ? block.text : "";
			// Defence-in-depth: providers flag redacted thinking, but the placeholder text itself is never forwarded either way.
			if (block.redacted === true || text === "[Reasoning redacted]") blocks.push({ kind: "thinking", text: "", redacted: true });
			else blocks.push({ kind: "thinking", text });
		} else if (block.type === "redacted_thinking") {
			blocks.push({ kind: "thinking", text: "", redacted: true });
		}
		// toolCall and every other block type are excluded by design (LS-1).
	}
	const attempt = typeof gen.attempt === "number" && Number.isFinite(gen.attempt) ? gen.attempt : 0;
	const taskId = run.taskId;
	const identity =
		(typeof taskId === "string" && taskId !== "") || (typeof taskId === "number" && Number.isFinite(taskId))
			? String(taskId)
			: typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp)
				? `ts${msg.timestamp}`
				: "run";
	capBlocks(blocks);
	return { key: `${identity}:${attempt}`, blocks };
}

/** Enforce LIVE_PARTIAL_MAX_BYTES on total block text (UTF-8 bytes), keeping the tail;
 *  the first kept block gains a leading ellipsis marking the drop. Block count and
 *  order are preserved (dropped blocks become empty) so indexes do not shift. */
function capBlocks(blocks: LivePartialBlock[]): void {
	const encoder = new TextEncoder();
	let total = 0;
	for (const b of blocks) total += encoder.encode(b.text).length;
	// Reserve 3 bytes for the leading ellipsis (U+2026 is 3 UTF-8 bytes).
	let excess = total - (LIVE_PARTIAL_MAX_BYTES - 3);
	if (excess <= 0) return;
	const decoder = new TextDecoder();
	let i = 0;
	while (excess > 0 && i < blocks.length) {
		const bytes = encoder.encode(blocks[i]!.text);
		if (bytes.length <= excess) {
			excess -= bytes.length;
			blocks[i] = { ...blocks[i]!, text: "" };
			i++;
		} else {
			// Advance a mid-character cut to the next UTF-8 boundary so the kept tail decodes
			// cleanly (no U+FFFD); the total then lands at most a few bytes under the cap, never over.
			let start = excess;
			while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
			blocks[i] = { ...blocks[i]!, text: decoder.decode(bytes.subarray(start)) };
			excess = 0;
		}
	}
	const firstKept = blocks.find((b) => b.text.length > 0);
	if (firstKept) firstKept.text = `…${firstKept.text}`;
}

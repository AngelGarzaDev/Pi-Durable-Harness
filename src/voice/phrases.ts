// Reply phrasing for streaming speech (PLAN S1a): pure text cutting, no I/O.
// Generation text arrives as whole accumulated snapshots (spike 1: replace-so-far,
// ~100ms trailing throttle), so PhraseCutter tracks the raw offset already emitted
// and cuts the NEXT unsent phrase from each new snapshot. The first phrase is cut
// short (first comma/semicolon/sentence end once it has ≥5 words, or at 8 words) so
// speech can start while the reply is still being written; later phrases run to a
// sentence end/newline (holding anything of ≤3 words) or 240 chars at a space.
// Cuts never land inside a code fence, inline code, a link destination or a bare URL;
// a fence (closed, or still open when the reply ends) is spoken as CODE_PHRASE.

export const CODE_PHRASE = "the code is in the chat";
export const MAX_PHRASE_CHARS = 240;
const FIRST_PHRASE_MIN_WORDS = 5;
const FIRST_PHRASE_MAX_WORDS = 8;
const LATER_PHRASE_MIN_WORDS = 4; // >3: shorter candidates are held (Pithagoras edge case)

// Words whose trailing period is not a sentence end ("Dr. Smith", "e.g. the hammer").
// A token containing an internal period or a single capital initial is also guarded.
const ABBREVIATIONS = new Set([
	"mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "approx", "dept",
	"est", "fig", "no", "vol", "pp", "inc", "ltd", "co", "e.g", "i.e", "u.s", "u.k",
]);

// The speakable form of a raw fragment: fences become CODE_PHRASE, links keep their
// text, bare URLs and HTML/emotion tags vanish, Markdown marks are stripped.
export function cleanForSpeech(raw: string): string {
	let text = raw;
	text = text.replace(/```[\s\S]*?(?:```|$)/g, ` ${CODE_PHRASE} `);
	text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
	text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
	text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");
	text = text.replace(/https?:\/\/\S+/g, " ");
	text = text.replace(/www\.\S+/g, " ");
	text = text.replace(/`([^`]*)`/g, "$1");
	text = text.replace(/<[^>]+>/g, " ");
	text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
	text = text.replace(/^\s{0,3}>\s?/gm, "");
	text = text.replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "");
	text = text.replace(/__([^_]+)__/g, "$1").replace(/_([^_]+)_/g, "$1");
	text = text.replace(/[*~`#]/g, "");
	text = text.replace(/\s+/g, " ").replace(/\s+([.,!?;:])/g, "$1").trim();
	return text;
}

function countWords(raw: string): number {
	const cleaned = cleanForSpeech(raw);
	if (cleaned === "") return 0;
	return cleaned.split(" ").filter((tok) => /[A-Za-z0-9]/.test(tok)).length;
}

// True when the '.' at dotIndex ends an abbreviation/initial/ellipsis, not a sentence.
function isAbbreviationDot(pending: string, dotIndex: number): boolean {
	if (dotIndex > 0 && pending[dotIndex - 1] === ".") return true; // ellipsis
	let start = dotIndex;
	while (start > 0 && !/\s/.test(pending[start - 1])) start--;
	const token = pending.slice(start, dotIndex);
	if (token === "") return false;
	if (ABBREVIATIONS.has(token.toLowerCase())) return true;
	if (token.includes(".")) return true; // e.g / U.S style tokens
	if (/^[A-Z]$/.test(token)) return true; // single-letter initial
	return false;
}

// Earliest cut end (raw index to consume through) in pending, or null to hold.
// With final=true (the reply is over) below-threshold candidates are accepted.
function findCut(pending: string, first: boolean, final: boolean): number | null {
	const minWords = first ? FIRST_PHRASE_MIN_WORDS : LATER_PHRASE_MIN_WORDS;
	let i = 0;
	while (i < pending.length) {
		const ch = pending[i];
		// Protected spans: skip whole; an unclosed span holds everything from here.
		if (pending.startsWith("```", i)) {
			const close = pending.indexOf("```", i + 3);
			if (close === -1) return null;
			i = close + 3;
			continue;
		}
		if (ch === "`") {
			const close = pending.indexOf("`", i + 1);
			if (close === -1) return null;
			i = close + 1;
			continue;
		}
		if (ch === "]" && pending[i + 1] === "(") {
			const close = pending.indexOf(")", i + 2);
			if (close === -1) return null;
			i = close + 1;
			continue;
		}
		if (pending.startsWith("http://", i) || pending.startsWith("https://", i)) {
			let j = i;
			while (j < pending.length && !/\s/.test(pending[j])) j++;
			i = j;
			continue;
		}
		if (ch === "<") {
			const close = pending.indexOf(">", i + 1);
			if (close !== -1 && close - i < 80) {
				i = close + 1;
				continue;
			}
		}
		// First-phrase hard cap: the space right after the 8th word.
		if (first && ch === " " && i > 0 && countWords(pending.slice(0, i)) === FIRST_PHRASE_MAX_WORDS && /\S/.test(pending.slice(i + 1))) {
			return i;
		}
		let candidateEnd: number | null = null;
		if (ch === "\n") {
			candidateEnd = i + 1;
		} else if (first && (ch === "," || ch === ";")) {
			candidateEnd = i + 1;
		} else if (ch === "." || ch === "!" || ch === "?") {
			const next = pending[i + 1];
			if ((next === undefined || next === " " || next === "\n" || next === "\t") && !(ch === "." && isAbbreviationDot(pending, i))) {
				candidateEnd = i + 1;
			}
		}
		if (candidateEnd !== null) {
			// Later phrases never exceed the 240-char cap, even when the sentence does.
			if (!first && candidateEnd > MAX_PHRASE_CHARS) {
				const cut = pending.lastIndexOf(" ", MAX_PHRASE_CHARS);
				if (cut > 0) return cut;
			}
			if (final || countWords(pending.slice(0, candidateEnd)) >= minWords) return candidateEnd;
			i = candidateEnd; // too short: hold and keep scanning
			continue;
		}
		i++;
	}
	// Later phrases: no punctuation cut — fall back to 240 chars at a space.
	if (!first && pending.length > MAX_PHRASE_CHARS) {
		const cut = pending.lastIndexOf(" ", MAX_PHRASE_CHARS);
		if (cut > 0) return cut;
	}
	return null;
}

function chunkByChars(text: string, max: number): string[] {
	const out: string[] = [];
	let rest = text;
	while (rest.length > max) {
		let cut = rest.lastIndexOf(" ", max);
		if (cut <= 0) cut = max;
		const piece = rest.slice(0, cut).trim();
		if (piece !== "") out.push(piece);
		rest = rest.slice(cut).trim();
	}
	if (rest !== "") out.push(rest);
	return out;
}

// On a diverged snapshot, resume from the common prefix (backed off to a word
// boundary) instead of replaying the whole text: already-spoken words stay spoken,
// only the diverged tail is re-cut. A snapshot that is a prefix of what was emitted
// simply consumes nothing more.
function alignedPrefix(emitted: string, next: string): string {
	let i = 0;
	const n = Math.min(emitted.length, next.length);
	while (i < n && emitted[i] === next[i]) i++;
	if (i === next.length) return next;
	let cut = i;
	while (cut > 0 && !/\s/.test(next[cut - 1])) cut--;
	return next.slice(0, cut);
}

export class PhraseCutter {
	#emitted = "";
	#phrases = 0;
	#lastSnapshot = "";

	// Feed a whole-text snapshot; returns newly cut, cleaned phrases to speak now.
	push(snapshot: string): string[] {
		this.#lastSnapshot = snapshot;
		if (!snapshot.startsWith(this.#emitted)) this.#emitted = alignedPrefix(this.#emitted, snapshot); // diverged: resume past the spoken prefix
		const out: string[] = [];
		let pending = snapshot.slice(this.#emitted.length);
		for (;;) {
			const end = findCut(pending, this.#phrases === 0, false);
			if (end === null || end <= 0) break;
			const raw = pending.slice(0, end);
			const cleaned = cleanForSpeech(raw);
			this.#emitted += raw;
			pending = pending.slice(end);
			if (cleaned !== "") {
				out.push(cleaned);
				this.#phrases++;
			}
		}
		return out;
	}

	// Flush at the end of the reply: cut what remains (thresholds relaxed), then
	// emit the cleaned remainder (an unclosed fence becomes CODE_PHRASE).
	finish(finalText?: string): string[] {
		const text = finalText ?? this.#lastSnapshot;
		if (!text.startsWith(this.#emitted)) this.#emitted = alignedPrefix(this.#emitted, text);
		let pending = text.slice(this.#emitted.length);
		const out: string[] = [];
		for (;;) {
			const end = findCut(pending, this.#phrases === 0, true);
			if (end === null || end <= 0) break;
			const raw = pending.slice(0, end);
			const cleaned = cleanForSpeech(raw);
			this.#emitted += raw;
			pending = pending.slice(end);
			if (cleaned !== "") {
				out.push(cleaned);
				this.#phrases++;
			}
		}
		this.#emitted = text;
		for (const chunk of chunkByChars(cleanForSpeech(pending), MAX_PHRASE_CHARS)) out.push(chunk);
		return out;
	}
}

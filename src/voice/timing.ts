// Per-turn voice timing (PLAN V0-2): a pure collector in the view-metrics style —
// no I/O and no clock here; callers pass epoch-ms marks in, and formatLine renders
// one "voice-timing k=v ..." line per turn. The voice socket marks what it observes
// (speechEnd at STT receipt, transcriptReady at STT success, firstTtsAudioByte at
// TTS success); the browser reports the rest (runStarted, firstSoundPlayed, ...)
// through the `timing` voice-socket message. First mark per field wins.
import type { VoiceChatId, VoiceTimingMarks } from "../../shared/protocol.js";

export interface VoiceTurnTiming {
	turnId: number;
	chatId: VoiceChatId;
	marks: VoiceTimingMarks;
}

const FIELDS = ["speechEnd", "transcriptReady", "runStarted", "firstModelText", "firstTtsAudioByte", "firstSoundPlayed"] as const;
type TimingField = (typeof FIELDS)[number];

function sanitizeTs(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function delta(later: number | undefined, earlier: number | undefined): string {
	return later !== undefined && earlier !== undefined ? String(Math.round(later - earlier)) : "-";
}

export class VoiceTimingCollector {
	#turns = new Map<number, VoiceTurnTiming>();

	begin(turnId: number, chatId: VoiceChatId): VoiceTurnTiming {
		let rec = this.#turns.get(turnId);
		if (rec === undefined) this.#turns.set(turnId, (rec = { turnId, chatId, marks: {} }));
		else rec.chatId = chatId;
		return rec;
	}

	mark(turnId: number, chatId: VoiceChatId, field: TimingField, ts: number): void {
		const value = sanitizeTs(ts);
		if (value === undefined) return;
		const rec = this.begin(turnId, chatId);
		if (rec.marks[field] === undefined) rec.marks[field] = value;
	}

	recordMarks(turnId: number, chatId: VoiceChatId, marks: VoiceTimingMarks): void {
		if (typeof marks !== "object" || marks === null) return;
		for (const field of FIELDS) this.mark(turnId, chatId, field, marks[field] as number);
	}

	// Removes and returns the turn's record (undefined when the turn was never begun),
	// so a repeated turn.closed cannot log the same turn twice.
	take(turnId: number): VoiceTurnTiming | undefined {
		const rec = this.#turns.get(turnId);
		if (rec !== undefined) this.#turns.delete(turnId);
		return rec;
	}

	formatLine(rec: VoiceTurnTiming): string {
		const chat = rec.chatId === null ? "-" : String(rec.chatId).replace(/\s+/g, "_");
		const m = rec.marks;
		return `voice-timing turn=${rec.turnId} chat=${chat} speechToTranscriptMs=${delta(m.transcriptReady, m.speechEnd)} transcriptToRunMs=${delta(m.runStarted, m.transcriptReady)} runToFirstTextMs=${delta(m.firstModelText, m.runStarted)} firstTextToTtsMs=${delta(m.firstTtsAudioByte, m.firstModelText)} ttsToSoundMs=${delta(m.firstSoundPlayed, m.firstTtsAudioByte)}`;
	}
}

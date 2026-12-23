// View patches (Arch E1): pure diff between the last broadcast view and the next full
// ViewMessage, so streaming updates can send only new entries plus changed settings
// instead of the whole transcript on every flush. Wired in E2: src/server.ts buildText
// diffs through here; the client store in public/view-patch.js applies the result.
//
// Why id alone is a sufficient entry version: pi-durable entries are immutable and
// append-only (EntryRecord {id, kind, model?, data?, ...} carries no rev, and the only
// mutation API is Tx.appendEntry). Streaming partials live in pi.live docs, never in
// entries, and billion-context folds append a bc.fold entry instead of rewriting their
// targets — so a raw-entry diff never sees an in-place change or a fold rewrite. The one
// structural change a diff must carry is the watch window's drop-oldest splice (newest
// 50 kept, oldest dropped past 100), expressed here as droppedIds.
//
// Seq model: per-chat, minted here at broadcast time (seq = prev.seq + 1). The first
// broadcast for a chat (prev.seq === 0) is always kind "full" — the caller sends the
// full ViewMessage itself with this seq. Anything the prefix check cannot explain
// (middle removal, reorder, duplicate or id-less entries, non-array entries) also
// degrades to "full", so a patch is only ever an append plus a possible drop-front.

import type { LiveDelta, LivePartial, ViewMessage } from "../../shared/protocol.js";

// The settings/panel fields carried on every full view. Inside a patch they appear
// only when their JSON changed vs the last broadcast snapshot; the requesting socket
// also gets direct *-result replies for most of these, but those do not advance this
// snapshot — only a broadcast does.
export type ViewPatchSettings = {
	review?: ViewMessage["review"];
	keepGoing?: ViewMessage["keepGoing"];
	billionContext?: ViewMessage["billionContext"];
	delegates?: ViewMessage["delegates"];
	internet?: ViewMessage["internet"];
	thinking?: ViewMessage["thinking"];
	model?: ViewMessage["model"];
};

// Fields that exist only in the view and change independently of entries; carried on
// every patch verbatim so clients never gate volatile UI on entry changes.
export type ViewPatchVolatile = {
	notice: ViewMessage["notice"];
	working: ViewMessage["working"];
	workingDetail: ViewMessage["workingDetail"];
	questions: ViewMessage["questions"];
	queued: ViewMessage["queued"];
	pushes: ViewMessage["pushes"];
	subagents: ViewMessage["subagents"];
	delegateCounts: ViewMessage["delegateCounts"];
	stats: ViewMessage["stats"];
};

export interface ViewPatchState {
	seq: number;
	entryIds: string[];
	settings: ViewPatchSettings;
	// LIVE-STREAM baseline: identity/lengths/kinds of the last broadcast live partial.
	liveKey: string | null;
	liveLengths: number[];
	liveKinds: string[];
	// True when the baseline degraded unreadable (non-array / id-less / duplicate ids).
	// The next diff must go full even if entries are readable again — an empty entryIds
	// list would otherwise vacuously prefix-match and patch, stranding ghost entries on
	// clients. False for a legitimately empty transcript, whose appends patch correctly.
	baselineUnreadable?: boolean;
}

// The patch payload before its wire discriminant: src/server.ts stamps it as the
// view-patch ServerMessage variant (shared/protocol.ts). Flat like ViewMessage: volatile fields
// verbatim, settings fields only where changed, plus the entry delta.
export type ViewPatchPayload = ViewPatchVolatile &
	ViewPatchSettings & {
		conversationId: number;
		seq: number;
		baseSeq: number;
		entries: unknown[];
		droppedIds: string[];
		liveDelta: LiveDelta;
	};

export type ViewDiff =
	| { kind: "full"; seq: number; state: ViewPatchState }
	| { kind: "patch"; patch: ViewPatchPayload; state: ViewPatchState };

export const VIEW_PATCH_SETTINGS_FIELDS = ["review", "keepGoing", "billionContext", "delegates", "internet", "thinking", "model"] as const;
const SETTINGS_FIELDS = VIEW_PATCH_SETTINGS_FIELDS;

export function createViewPatchState(): ViewPatchState {
	return { seq: 0, entryIds: [], settings: {}, baselineUnreadable: false, liveKey: null, liveLengths: [], liveKinds: [] };
}

function entryKey(entry: unknown): string | undefined {
	if (typeof entry !== "object" || entry === null) return undefined;
	const id = (entry as { id?: unknown }).id;
	return typeof id === "string" || typeof id === "number" ? String(id) : undefined;
}

function settingsSnapshot(full: ViewMessage): ViewPatchSettings {
	return {
		review: full.review,
		keepGoing: full.keepGoing,
		billionContext: full.billionContext,
		delegates: full.delegates,
		internet: full.internet,
		thinking: full.thinking,
		model: full.model,
	};
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value, i) => value === b[i]);
}

function liveStateOf(live: LivePartial | null | undefined): { liveKey: string | null; liveLengths: number[]; liveKinds: string[] } {
	const blocks = live?.blocks ?? [];
	return { liveKey: live ? live.key : null, liveLengths: blocks.map((b) => b.text.length), liveKinds: blocks.map((b) => b.kind) };
}

// LIVE-STREAM delta (LS-2): partials are cumulative snapshots, so diff successive ones by
// block lengths. Appended-only growth ships just the new slices; any key change, block-count
// change, shrink, or kind change ships a reset (step boundaries replace the whole partial).
// Generation end (live null after non-null) resets to null so clients drop the live block in
// the same pass the committed entry lands.
function liveDeltaOf(state: ViewPatchState, live: LivePartial | null | undefined): LiveDelta {
	const prevLengths = state.liveLengths ?? [];
	const prevKinds = state.liveKinds ?? [];
	if (!live) {
		return state.liveKey === null && prevLengths.length === 0 ? null : { reset: true, live: null };
	}
	const lengths = live.blocks.map((b) => b.text.length);
	const reset =
		state.liveKey !== live.key ||
		lengths.length !== prevLengths.length ||
		lengths.some((n, i) => n < prevLengths[i]! || live.blocks[i]!.kind !== prevKinds[i]);
	if (reset) return { reset: true, live };
	const appends: { index: number; text: string }[] = [];
	for (let i = 0; i < lengths.length; i++) {
		if (lengths[i]! > prevLengths[i]!) appends.push({ index: i, text: live.blocks[i]!.text.slice(prevLengths[i]) });
	}
	return appends.length > 0 ? { key: live.key, appends } : null;
}

// Diff `full` against the last broadcast `state`. Pure: `state` is never mutated; the
// caller commits `result.state` only after a successful build/broadcast.
export function diffView(state: ViewPatchState, full: ViewMessage): ViewDiff {
	const seq = state.seq + 1;
	const settings = settingsSnapshot(full);
	const rawEntries = (full.view as { entries?: unknown } | null | undefined)?.entries;
	// Unreadable entries (non-array, id-less, duplicated) can never form a baseline:
	// degrade to full with an empty baseline so later diffs degrade too, until a
	// readable full view rebaselines.
	if (!Array.isArray(rawEntries)) return { kind: "full", seq, state: { seq, entryIds: [], settings, baselineUnreadable: true, ...liveStateOf(full.live) } };
	const ids: string[] = [];
	for (const entry of rawEntries) {
		const key = entryKey(entry);
		if (key === undefined) return { kind: "full", seq, state: { seq, entryIds: [], settings, baselineUnreadable: true, ...liveStateOf(full.live) } };
		ids.push(key);
	}
	if (new Set(ids).size !== ids.length) return { kind: "full", seq, state: { seq, entryIds: [], settings, baselineUnreadable: true, ...liveStateOf(full.live) } };
	const nextState: ViewPatchState = { seq, entryIds: ids, settings, baselineUnreadable: false, ...liveStateOf(full.live) };
	// First broadcast for the chat: the caller sends the full message itself.
	if (state.seq === 0) return { kind: "full", seq, state: nextState };
	if (state.baselineUnreadable) return { kind: "full", seq, state: nextState };
	const newIds = new Set(ids);
	const kept = state.entryIds.filter((id) => newIds.has(id));
	const droppedIds = state.entryIds.filter((id) => !newIds.has(id));
	const prefixKept = sameStrings(ids.slice(0, kept.length), kept);
	const suffixKept = sameStrings(state.entryIds.slice(droppedIds.length), kept);
	if (!prefixKept || !suffixKept) {
		// Middle removal or reorder: only a full resync can explain it.
		return { kind: "full", seq, state: nextState };
	}
	const changedSettings: Record<string, unknown> = {};
	for (const field of SETTINGS_FIELDS) {
		if (JSON.stringify(state.settings[field]) !== JSON.stringify(full[field])) {
			changedSettings[field] = full[field];
		}
	}
	const liveDelta = liveDeltaOf(state, full.live);
	const patch: ViewPatchPayload = {
		conversationId: full.conversationId,
		seq,
		baseSeq: state.seq,
		entries: rawEntries.slice(kept.length),
		droppedIds,
		liveDelta,
		notice: full.notice,
		working: full.working,
		workingDetail: full.workingDetail,
		questions: full.questions,
		queued: full.queued,
		pushes: full.pushes,
		subagents: full.subagents,
		delegateCounts: full.delegateCounts,
		stats: full.stats,
		...(changedSettings as ViewPatchSettings),
	};
	return { kind: "patch", patch, state: nextState };
}

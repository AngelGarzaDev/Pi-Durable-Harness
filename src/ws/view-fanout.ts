// Arch E-followup2: the server's view-patch fanout (buildText/deliver/baselines/resync
// snapshot), extracted from src/server.ts so the wiring — baseline-mismatch full fallback,
// resync recovery, failed-call reset, commit-after-stringify — is testable in-process with
// fake sockets (tests/view-patch-wiring.test.ts). Behavior is the E2 wiring verbatim: the
// server keeps owning the map instances and passes them in; buildText/deliver pairing stays
// synchronous through the stash map (the registry calls buildText then deliver back to back).
import { createViewPatchState, diffView, type ViewPatchState } from "./view-patch.js";
import type { ServerMessage, ViewMessage } from "../../shared/protocol.js";

export interface ViewFanoutSocketLike {
	readyState: number;
	OPEN: number;
	send(data: string): unknown;
}

export type ViewFanoutStash =
	| { kind: "full"; seq: number }
	| { kind: "patch"; seq: number; baseSeq: number; fullPayload: ViewMessage };

export interface ViewFanoutMaps<Value> {
	states: Map<string, ViewPatchState>;
	baselines: WeakMap<object, number>;
	lastValue: Map<string, Value>;
	lastFull: Map<string, ViewMessage>;
	stash: Map<string, ViewFanoutStash>;
	stringifyMs: Map<string, number>;
}

export interface ViewFanoutDeps<Value extends { entries: readonly unknown[] }, Socket extends ViewFanoutSocketLike> {
	maps: ViewFanoutMaps<Value>;
	// Builds the full view payload for a flush (the fanout stamps the seq). May throw (e.g.
	// no conversation); a throw here leaves every baseline map untouched.
	buildFull: (chatId: string, value: Value) => ViewMessage;
	socketsFor: (chatId: string) => Iterable<Socket>;
	recordBuild?: (chatId: string, ms: number, entries: number) => void;
	recordSent?: (chatId: string, bytes: number, stringifyMs: number) => void;
	// Latest watch value for a resync rebuild when no broadcast snapshot is cached. May throw.
	// May return undefined when no live watch value exists (resync then reports no snapshot).
	currentValue?: (chatId: string) => Value | undefined;
}

export interface ViewFanout<Value extends { entries: readonly unknown[] }, Socket extends ViewFanoutSocketLike> {
	buildText: (chatId: string, value: Value) => string;
	deliver: (chatId: string, text: string, subscribers?: readonly Socket[]) => void;
	dropBaseline: (chatId: string) => void;
	forgetSocket: (socket: Socket) => void;
	setBaseline: (socket: Socket, seq: number) => void;
	resyncSnapshot: (chatId: string) => { payload: ViewMessage; value: Value | undefined } | null;
}

export function createViewPatchFanout<Value extends { entries: readonly unknown[] }, Socket extends ViewFanoutSocketLike>(deps: ViewFanoutDeps<Value, Socket>): ViewFanout<Value, Socket> {
	const { maps } = deps;
	return {
		buildText(chatId, value) {
			const buildStartedAt = performance.now();
			const payload = deps.buildFull(chatId, value);
			deps.recordBuild?.(chatId, performance.now() - buildStartedAt, value.entries.length);
			// Diff against the last broadcast baseline. State/last-value commit only after
			// the text stringifies, so a build or stringify throw (registry onError path)
			// leaves the baseline untouched and the next successful flush still patches
			// against it.
			let patchState = maps.states.get(chatId);
			if (patchState === undefined) patchState = createViewPatchState();
			const diff = diffView(patchState, payload);
			const seq = diff.kind === "full" ? diff.seq : diff.patch.seq;
			const fullPayload: ViewMessage = { ...payload, seq };
			const stringifyStartedAt = performance.now();
			let text: string;
			if (diff.kind === "full") {
				text = JSON.stringify(fullPayload);
				maps.stash.set(chatId, { kind: "full", seq });
			} else {
				const patchPayload: ServerMessage = { type: "view-patch", ...diff.patch };
				text = JSON.stringify(patchPayload);
				maps.stash.set(chatId, { kind: "patch", seq, baseSeq: diff.patch.baseSeq, fullPayload });
			}
			maps.states.set(chatId, diff.state);
			maps.lastValue.set(chatId, value);
			maps.lastFull.set(chatId, fullPayload);
			maps.stringifyMs.set(chatId, performance.now() - stringifyStartedAt);
			return text;
		},
		deliver(chatId, text, subscribers) {
			const stringifyMs = maps.stringifyMs.get(chatId) ?? 0;
			maps.stringifyMs.delete(chatId);
			const stash = maps.stash.get(chatId);
			maps.stash.delete(chatId);
			deps.recordSent?.(chatId, Buffer.byteLength(text), stringifyMs);
			let fullText: string | undefined;
			// Honor the registry's subscriber list when the caller passes one (the server
			// wrapper does): a socket merely present in chatSockets (pending join, or
			// departing during a chat switch) is not a subscriber and must not receive
			// this flush. No-arg callers (tests) keep the socketsFor fallback. A socket
			// that IS subscribed but has no baseline still gets the full-view fallback
			// below, never an inapplicable patch.
			for (const target of [...(subscribers ?? deps.socketsFor(chatId))]) {
				if (target.readyState !== target.OPEN) continue;
				try {
					if (stash !== undefined && stash.kind === "patch" && maps.baselines.get(target) !== stash.baseSeq) {
						// Baseline mismatch (join race, thrown send, gap): this socket gets the full
						// view built for this flush instead of the patch it cannot apply.
						fullText ??= JSON.stringify(stash.fullPayload);
						target.send(fullText);
						deps.recordSent?.(chatId, Buffer.byteLength(fullText), 0);
					} else {
						target.send(text);
					}
					if (stash !== undefined) maps.baselines.set(target, stash.seq);
				} catch {
					// One dying socket must not stop the fan-out to the others. Its baseline stays
					// stale, so the next flush falls back to a full view for it.
				}
			}
		},
		dropBaseline(chatId) {
			maps.states.delete(chatId);
			maps.lastValue.delete(chatId);
			maps.lastFull.delete(chatId);
		},
		forgetSocket(socket) {
			maps.baselines.delete(socket);
		},
		setBaseline(socket, seq) {
			maps.baselines.set(socket, seq);
		},
		resyncSnapshot(chatId) {
			const seq = maps.states.get(chatId)?.seq ?? 0;
			const lastFull = maps.lastFull.get(chatId);
			try {
				if (lastFull !== undefined && lastFull.seq === seq) {
					// Exact broadcast snapshot (entries + settings) at the current seq.
					return { payload: lastFull, value: maps.lastValue.get(chatId) };
				}
				const value = maps.lastValue.get(chatId) ?? deps.currentValue?.(chatId);
				if (value === undefined) return null;
				return { payload: { ...deps.buildFull(chatId, value), seq }, value };
			} catch {
				return null;
			}
		},
	};
}

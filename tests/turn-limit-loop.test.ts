// The turn-limit host loop (src/agent/turn-limit.ts) against a fake conversation and a faux judge model:
// a run settling unanswered at the turn limit is resumed only when the evidence/judge say progressing,
// counts against the shared keep-going budget, and every outcome is recorded before any resume.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { registerApiProvider, unregisterApiProviders } from "@earendil-works/pi-ai/compat";
import { createTurnLimitWatcher } from "../src/agent/turn-limit.ts";

async function waitFor(read: () => unknown, ms = 15000, what = "thing"): Promise<void> {
	const end = Date.now() + ms;
	for (;;) {
		if (read()) return;
		if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 25));
	}
}

class FakeSubmission {
	constructor(readonly settled: any) {}
	async wait() {
		return this.settled;
	}
}

class FakeConv {
	id = 7;
	entriesList: any[] = [];
	drafts: any[] = [];
	writes: any[] = [];
	private nextId = 100;
	constructor(initial: any[], private nextSettled: any[], private modelId: string) {
		this.entriesList = initial.map((e, i) => ({ id: i + 1, ...e }));
	}
	async entries() {
		return { items: [...this.entriesList].reverse() };
	}
	async agent() {
		return { model: { provider: "faux-tl", modelId: this.modelId } };
	}
	async submit(draft: any) {
		if (draft.type === "write") {
			this.writes.push(draft);
			this.entriesList.push({ id: ++this.nextId, kind: draft.entry.kind, data: draft.entry.data });
			return new FakeSubmission({ status: "done", entry: {} });
		}
		if (draft.type === "input") {
			this.drafts.push(draft);
			this.entriesList.push({ id: ++this.nextId, kind: "pi.user", model: [{ role: "user", content: String(draft.content) }] });
			return new FakeSubmission(this.nextSettled.shift() ?? { status: "done", answer: {} });
		}
		return new FakeSubmission({ status: "done" });
	}
}

const userEntry = (text: string) => ({ kind: "pi.user", model: [{ role: "user", content: text }] });
const callEntry = (name: string, args: any) => ({ kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "toolCall", id: "c", name, arguments: args }] }] });
const resultEntry = (name: string, ok: boolean) => ({ kind: "pi.tool", model: [{ role: "toolResult", toolCallId: "c", toolName: name, content: [{ type: "text", text: "done" }], isError: !ok, timestamp: 0 }] });
const TURN_LIMIT = { status: "unanswered", reason: "turn_limit", detail: "3 turns" };

function makeFaux(responses: string[]) {
	const apiId = `faux-tl-${Math.random().toString(36).slice(2, 10)}`;
	const core = createFauxCore({ api: apiId, provider: "faux-tl" });
	registerApiProvider({ api: core.api, stream: core.stream, streamSimple: core.streamSimple }, apiId);
	const models = createModels();
	models.setProvider(createProvider({
		id: core.provider,
		auth: { apiKey: { name: "Faux", resolve: async () => ({ auth: {} }) } },
		models: core.models,
		api: { stream: core.stream, streamSimple: core.streamSimple, fetchDeferred: core.fetchDeferred, cancelDeferred: core.cancelDeferred },
	}));
	core.setResponses(responses.map((r) => fauxAssistantMessage(r)));
	return { models, cleanup: () => unregisterApiProviders(apiId), modelId: core.getModel().id };
}

function makeWatcher(models: any, opts: { on?: boolean; maxContinues?: number; effectiveOn?: boolean } = {}) {
	return createTurnLimitWatcher({
		context: {},
		keepGoing: { get: () => ({ on: opts.on ?? true, maxContinues: opts.maxContinues ?? 1 }), effectiveOn: () => opts.effectiveOn ?? (opts.on ?? true) },
		reviews: { get: () => ({}) },
		models,
	} as never);
}

test("progressing: resumes with the judge notes, check entry recorded before the resume", async () => {
	const faux = makeFaux(["PROGRESSING\nMigration is half done; next update the schema version. Do not rerun completed steps."]);
	try {
		const conv = new FakeConv(
			[userEntry("Migrate the database"), callEntry("bash", { command: "ls" }), resultEntry("bash", true), callEntry("read", { path: "schema.sql" }), resultEntry("read", true)],
			[{ status: "done", answer: {} }],
			faux.modelId,
		);
		makeWatcher(faux.models)(conv as never, new FakeSubmission(TURN_LIMIT) as never);
		await waitFor(() => conv.drafts.length === 1, 15000, "resume draft");
		assert.match(conv.drafts[0].content, /^\[Turn limit\]/);
		assert.match(conv.drafts[0].content, /schema version/);
		assert.equal(conv.drafts[0].whenBusy, "followUp");
		assert.equal(conv.writes.length, 1);
		assert.equal(conv.writes[0].entry.kind, "turn-limit-check");
		assert.equal(conv.writes[0].entry.data.verdict, "progressing");
		const checkIdx = conv.entriesList.findIndex((e) => e.kind === "turn-limit-check");
		const resumeIdx = conv.entriesList.findIndex((e) => e.kind === "pi.user" && String(e.model[0].content).startsWith("[Turn limit]"));
		assert.ok(checkIdx >= 0 && resumeIdx > checkIdx, "check entry recorded before the resume message");
	} finally {
		faux.cleanup();
	}
});

test("stuck: the judge stops the run with its reason and no resume is sent", async () => {
	const faux = makeFaux(["STUCK\nIt keeps retrying the same failing migration."]);
	try {
		const conv = new FakeConv([userEntry("Migrate the database"), callEntry("bash", { command: "migrate" }), resultEntry("bash", false)], [], faux.modelId);
		makeWatcher(faux.models)(conv as never, new FakeSubmission(TURN_LIMIT) as never);
		await waitFor(() => conv.writes.length === 1, 15000, "check entry");
		assert.equal(conv.drafts.length, 0);
		assert.equal(conv.writes[0].entry.data.verdict, "stuck");
		assert.match(conv.writes[0].entry.data.reason, /same failing migration/);
	} finally {
		faux.cleanup();
	}
});

test("deterministic: repeated identical calls stop with no judge call", async () => {
	const faux = makeFaux([]); // no responses queued: a judge call would fail and be recorded as "error"
	try {
		const conv = new FakeConv(
			[userEntry("Build it"), callEntry("bash", { command: "make" }), resultEntry("bash", true), callEntry("bash", { command: "make" }), resultEntry("bash", true), callEntry("bash", { command: "make" }), resultEntry("bash", true)],
			[],
			faux.modelId,
		);
		makeWatcher(faux.models)(conv as never, new FakeSubmission(TURN_LIMIT) as never);
		await waitFor(() => conv.writes.length === 1, 15000, "check entry");
		assert.equal(conv.drafts.length, 0);
		assert.equal(conv.writes[0].entry.data.verdict, "deterministic");
		assert.match(conv.writes[0].entry.data.reason, /3 times/);
	} finally {
		faux.cleanup();
	}
});

test("cap: a request that already spent its keep-going budget is not resumed again", async () => {
	const faux = makeFaux(["PROGRESSING\nMore work to do."]);
	try {
		const conv = new FakeConv([userEntry("Migrate the database"), userEntry("[Turn limit] Continue from where you left off.")], [], faux.modelId);
		makeWatcher(faux.models, { maxContinues: 1 })(conv as never, new FakeSubmission(TURN_LIMIT) as never);
		await waitFor(() => conv.writes.length === 1, 15000, "check entry");
		assert.equal(conv.drafts.length, 0);
		assert.equal(conv.writes[0].entry.data.verdict, "cap");
	} finally {
		faux.cleanup();
	}
});

test("garbled judge reply fails closed: stuck, no resume", async () => {
	const faux = makeFaux(["Sure, that looks fine, carry on."]);
	try {
		const conv = new FakeConv([userEntry("Migrate the database"), callEntry("bash", { command: "ls" }), resultEntry("bash", true)], [], faux.modelId);
		makeWatcher(faux.models)(conv as never, new FakeSubmission(TURN_LIMIT) as never);
		await waitFor(() => conv.writes.length === 1, 15000, "check entry");
		assert.equal(conv.drafts.length, 0);
		assert.equal(conv.writes[0].entry.data.verdict, "stuck");
	} finally {
		faux.cleanup();
	}
});

test("keep-going off: the turn limit stands with no check and no resume", async () => {
	const faux = makeFaux(["PROGRESSING\nMore work to do."]);
	try {
		const conv = new FakeConv([userEntry("Migrate the database"), callEntry("bash", { command: "ls" }), resultEntry("bash", true)], [], faux.modelId);
		makeWatcher(faux.models, { on: false })(conv as never, new FakeSubmission(TURN_LIMIT) as never);
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(conv.writes.length, 0);
		assert.equal(conv.drafts.length, 0);
	} finally {
		faux.cleanup();
	}
});
test("voice held: the turn limit stands with no check and no resume even with keep-going on", async () => {
	const faux = makeFaux(["PROGRESSING\nMore work to do."]);
	try {
		const conv = new FakeConv([userEntry("Migrate the database"), callEntry("bash", { command: "ls" }), resultEntry("bash", true)], [], faux.modelId);
		makeWatcher(faux.models, { on: true, effectiveOn: false })(conv as never, new FakeSubmission(TURN_LIMIT) as never);
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(conv.writes.length, 0);
		assert.equal(conv.drafts.length, 0);
	} finally {
		faux.cleanup();
	}
});

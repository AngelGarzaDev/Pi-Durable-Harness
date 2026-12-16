// Styled confirm dialog (PR1-3): fake-element tests for public/views/confirm-view.js plus
// source pins on the shell markup, CSS and PUBLIC_FILES registration. No browser, no jsdom.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeConfirmOptions, confirmEnabled, createConfirmAction } from "../public/views/confirm-view.js";

const root = join(import.meta.dirname, "..");

type Handler = (e: FakeEvent) => void;
interface FakeEvent {
	target: unknown;
	clientX: number;
	clientY: number;
	key?: string;
	preventDefaultCalls: number;
	preventDefault: () => void;
}

function fakeEl() {
	const listeners = new Map<string, Handler[]>();
	const el: Record<string, unknown> & {
		textContent: string; value: string; hidden: boolean; disabled: boolean;
		dataset: Record<string, string>; focusCalls: number; selectCalls: number;
	} = {
		textContent: "", value: "", hidden: false, disabled: false, dataset: {},
		focusCalls: 0, selectCalls: 0,
		focus() { el.focusCalls++; },
		select() { el.selectCalls++; },
		addEventListener(type: string, fn: Handler) {
			const list = listeners.get(type) ?? [];
			list.push(fn);
			listeners.set(type, list);
		},
		dispatch(type: string, props: Record<string, unknown> = {}) {
			const ev: FakeEvent = {
				target: el, clientX: 0, clientY: 0, preventDefaultCalls: 0,
				preventDefault() { ev.preventDefaultCalls++; },
				...props,
			} as FakeEvent;
			for (const fn of listeners.get(type) ?? []) fn(ev);
			return ev;
		},
	};
	return el;
}

function fakeDialog(asyncClose = false) {
	const el = fakeEl() as ReturnType<typeof fakeEl> & {
		open: boolean;
		showModal: () => void;
		close: () => void;
		getBoundingClientRect: () => { left: number; top: number; right: number; bottom: number };
	};
	el.open = false;
	el.showModal = () => { el.open = true; };
	el.close = () => {
		if (!el.open) return;
		el.open = false;
		// Browsers queue "close" as a task; the async fake reproduces that ordering.
		if (asyncClose) setTimeout(() => el.dispatch("close"), 0);
		else el.dispatch("close");
	};
	el.getBoundingClientRect = () => ({ left: 100, top: 100, right: 400, bottom: 300 });
	return el;
}

function setup(asyncClose = false) {
	const dialog = fakeDialog(asyncClose);
	const els = {
		dialog,
		title: fakeEl(),
		body: fakeEl(),
		inputRow: fakeEl(),
		inputLabel: fakeEl(),
		input: fakeEl(),
		ok: fakeEl(),
		cancel: fakeEl(),
	};
	// Focus precedence only works after showModal: focusing a closed dialog is a no-op in browsers.
	for (const el of [els.input, els.ok, els.cancel]) {
		const origFocus = el.focus;
		el.focus = () => { assert.equal(dialog.open, true, "focus only after showModal"); origFocus(); };
	}
	const confirmAction = createConfirmAction(els as never);
	return { ...els, confirmAction };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function tracked(promise: Promise<unknown>) {
	const state = { settled: false, value: undefined as unknown };
	void promise.then((v) => { state.settled = true; state.value = v; });
	return state;
}

test("normalizeConfirmOptions applies defaults and nulls empty type/input labels", () => {
	assert.deepEqual(normalizeConfirmOptions({}), {
		title: "", body: "", confirmLabel: "OK", danger: false,
		typeToConfirm: null, inputLabel: null, initial: "",
	});
	assert.deepEqual(normalizeConfirmOptions(undefined), {
		title: "", body: "", confirmLabel: "OK", danger: false,
		typeToConfirm: null, inputLabel: null, initial: "",
	});
	assert.equal(normalizeConfirmOptions({ typeToConfirm: "" }).typeToConfirm, null);
	assert.equal(normalizeConfirmOptions({ typeToConfirm: 42 }).typeToConfirm, null);
	assert.equal(normalizeConfirmOptions({ typeToConfirm: "Foo" }).typeToConfirm, "Foo");
	assert.equal(normalizeConfirmOptions({ inputLabel: "" }).inputLabel, null);
	assert.equal(normalizeConfirmOptions({ inputLabel: "Name" }).inputLabel, "Name");
	assert.deepEqual(
		normalizeConfirmOptions({ title: "T", body: "B", confirmLabel: "Go", danger: true, initial: "x" }),
		{ title: "T", body: "B", confirmLabel: "Go", danger: true, typeToConfirm: null, inputLabel: null, initial: "x" },
	);
});

test("confirmEnabled is exact (no trim) in type mode and always true otherwise", () => {
	const typeNorm = normalizeConfirmOptions({ typeToConfirm: "Foo" });
	assert.equal(confirmEnabled("Foo", typeNorm), true);
	assert.equal(confirmEnabled(" Foo", typeNorm), false);
	assert.equal(confirmEnabled("Foo ", typeNorm), false);
	assert.equal(confirmEnabled("foo", typeNorm), false);
	assert.equal(confirmEnabled("", typeNorm), false);
	assert.equal(confirmEnabled("anything", normalizeConfirmOptions({})), true);
	assert.equal(confirmEnabled("", normalizeConfirmOptions({ inputLabel: "Name" })), true);
});

test("plain dialog: setup writes text/labels, OK resolves true, Cancel resolves false", async () => {
	const s = setup();
	const p = s.confirmAction({ title: "Sure?", body: "Body text", confirmLabel: "Yes" });
	assert.equal(s.title.textContent, "Sure?");
	assert.equal(s.body.textContent, "Body text");
	assert.equal(s.ok.textContent, "Yes");
	assert.equal(s.ok.disabled, false);
	assert.equal(s.inputRow.hidden, true);
	assert.equal(s.dialog.dataset.danger, "false");
	assert.equal(s.dialog.open, true);
	s.ok.dispatch("click");
	assert.equal(await p, true);
	assert.equal(s.dialog.open, false);

	const p2 = s.confirmAction({ title: "Again?" });
	assert.equal(s.ok.textContent, "OK", "the default label is restored on reuse");
	s.cancel.dispatch("click");
	assert.equal(await p2, false);
	assert.equal(s.dialog.open, false);
});

test("plain danger focuses Cancel, plain normal focuses OK, input mode focuses and selects the input", async () => {
	const s = setup();
	const danger = s.confirmAction({ title: "Danger", danger: true });
	assert.equal(s.cancel.focusCalls, 1);
	assert.equal(s.ok.focusCalls, 0);
	assert.equal(s.dialog.dataset.danger, "true");
	s.cancel.dispatch("click");
	assert.equal(await danger, false);

	const plain = s.confirmAction({ title: "Plain" });
	assert.equal(s.ok.focusCalls, 1);
	s.ok.dispatch("click");
	assert.equal(await plain, true);

	const inputMode = s.confirmAction({ title: "Name it", inputLabel: "Name" });
	assert.equal(s.input.focusCalls, 1);
	assert.equal(s.input.selectCalls, 1);
	assert.equal(s.inputRow.hidden, false);
	assert.equal(s.inputLabel.textContent, "Name");
	s.cancel.dispatch("click");
	assert.equal(await inputMode, null);
});

test("Escape (dialog cancel event) preventDefaults and resolves the cancel value", async () => {
	const s = setup();
	const p = s.confirmAction({ title: "Esc?" });
	const ev = s.dialog.dispatch("cancel");
	assert.equal(ev.preventDefaultCalls, 1);
	assert.equal(await p, false);
	assert.equal(s.dialog.open, false);

	const p2 = s.confirmAction({ title: "Esc?", inputLabel: "Name" });
	s.dialog.dispatch("cancel");
	assert.equal(await p2, null, "input mode cancels to null on Escape");
});

test("a close event while pending settles with the cancel value, and settling is once-only", async () => {
	const s = setup();
	const p = s.confirmAction({ title: "Close?" });
	s.dialog.open = false; // a real dialog is already closed when its close event fires
	s.dialog.dispatch("close");
	assert.equal(await p, false);
	// Late clicks after settling do not change the outcome.
	s.ok.dispatch("click");
	s.cancel.dispatch("click");
	assert.equal(await p, false);

	const p2 = s.confirmAction({ title: "Close?", inputLabel: "Name" });
	s.dialog.open = false;
	s.dialog.dispatch("close");
	assert.equal(await p2, null);
});

test("backdrop clicks: inside the rect (or on a child) stay open, outside cancels", async () => {
	const s = setup();
	const p = s.confirmAction({ title: "Backdrop?" });
	const state = tracked(p);
	s.dialog.dispatch("click", { target: s.dialog, clientX: 200, clientY: 200 });
	s.dialog.dispatch("click", { target: s.ok, clientX: 0, clientY: 0 });
	await tick();
	assert.equal(state.settled, false, "inside/child clicks leave the dialog pending");
	assert.equal(s.dialog.open, true);
	s.dialog.dispatch("click", { target: s.dialog, clientX: 50, clientY: 200 });
	assert.equal(await p, false);
	assert.equal(s.dialog.open, false);
});

test("type mode: OK stays disabled until the exact text is typed; wrong Enter stays open, exact Enter confirms", async () => {
	const s = setup();
	const p = s.confirmAction({
		title: "Delete it?", confirmLabel: "Delete", danger: true,
		typeToConfirm: "myfolder", inputLabel: "Type myfolder to confirm",
	});
	assert.equal(s.ok.disabled, true);
	assert.equal(s.inputRow.hidden, false);
	assert.equal(s.inputLabel.textContent, "Type myfolder to confirm");
	assert.equal(s.input.value, "");

	s.input.value = "myfolder ";
	s.input.dispatch("input");
	assert.equal(s.ok.disabled, true, "a trailing space does not enable OK (no trim)");
	s.input.dispatch("keydown", { key: "Enter" });
	assert.equal(s.dialog.open, true, "Enter with a wrong type stays open");

	s.input.value = "myfolder";
	s.input.dispatch("input");
	assert.equal(s.ok.disabled, false, "the exact text enables OK on the input event");
	const ev = s.input.dispatch("keydown", { key: "Enter" });
	assert.equal(ev.preventDefaultCalls, 1);
	assert.equal(await p, true);
	assert.equal(s.dialog.open, false);
});

test("type mode without an inputLabel derives the label from the typed word", async () => {
	const s = setup();
	const p = s.confirmAction({ title: "Delete?", typeToConfirm: "gone" });
	assert.equal(s.inputLabel.textContent, "Type gone to confirm");
	s.cancel.dispatch("click");
	assert.equal(await p, false, "type mode cancels to false, not null");
});

test("input mode: initial value is prefilled, Enter resolves the raw string, Cancel resolves null", async () => {
	const s = setup();
	const p = s.confirmAction({ title: "Rename", inputLabel: "Folder name", initial: "old-name" });
	assert.equal(s.input.value, "old-name");
	s.input.value = "new-name";
	s.input.dispatch("keydown", { key: "Enter" });
	assert.equal(await p, "new-name");

	const p2 = s.confirmAction({ title: "Rename", inputLabel: "Folder name" });
	assert.equal(s.input.value, "", "the input is cleared on the next open when no initial is given");
	s.input.value = "typed but cancelled";
	s.cancel.dispatch("click");
	assert.equal(await p2, null);
});

test("input mode OK click resolves the current input value, including empty", async () => {
	const s = setup();
	const p = s.confirmAction({ title: "Name?", inputLabel: "Name" });
	s.ok.dispatch("click");
	assert.equal(await p, "");
});

test("a second call while pending returns the SAME promise and its options are ignored", async () => {
	const s = setup();
	const p1 = s.confirmAction({ title: "First", confirmLabel: "First OK" });
	const p2 = s.confirmAction({ title: "Second", confirmLabel: "Second OK", danger: true });
	assert.strictEqual(p2, p1);
	assert.equal(s.title.textContent, "First");
	assert.equal(s.ok.textContent, "First OK");
	assert.equal(s.dialog.dataset.danger, "false");
	s.ok.dispatch("click");
	assert.equal(await p1, true);
});

test("sequential reuse resets label, danger flag, input row and disabled state", async () => {
	const s = setup();
	const p1 = s.confirmAction({ title: "T", typeToConfirm: "word", danger: true, confirmLabel: "Delete" });
	s.input.value = "word";
	s.input.dispatch("input");
	s.ok.dispatch("click");
	assert.equal(await p1, true);

	const p2 = s.confirmAction({ title: "Plain again" });
	assert.equal(s.ok.textContent, "OK");
	assert.equal(s.dialog.dataset.danger, "false");
	assert.equal(s.inputRow.hidden, true);
	assert.equal(s.inputLabel.textContent, "");
	assert.equal(s.ok.disabled, false);
	assert.equal(s.input.value, "");
	s.cancel.dispatch("click");
	assert.equal(await p2, false);
});

test("source: the confirm dialog markup sits after the settings dialog, CSS display is [open]-only, the module is served", () => {
	const html = readFileSync(join(root, "public/index.html"), "utf8");
	const css = readFileSync(join(root, "public/app.css"), "utf8");
	const server = readFileSync(join(root, "src/server.ts"), "utf8");
	const view = readFileSync(join(root, "public/views/confirm-view.js"), "utf8");

	const settingsAt = html.indexOf('<dialog id="globaldlg"');
	const settingsEnd = html.indexOf("</dialog>", settingsAt);
	const confirmAt = html.indexOf('<dialog id="confirmdlg"');
	assert.ok(settingsAt >= 0 && settingsEnd > settingsAt, "the settings dialog exists and closes");
	assert.ok(confirmAt > settingsEnd, "#confirmdlg sits immediately after the settings dialog's closing tag (never between #top and #globaldlg)");
	for (const id of ["confirmtitle", "confirmbody", "confirmrow", "confirmlabel", "confirminput", "confirmcancel", "confirmok"]) {
		assert.ok(html.includes(`id="${id}"`), `#${id} is in the shell`);
	}
	assert.match(html, /<dialog id="confirmdlg" aria-labelledby="confirmtitle" aria-describedby="confirmbody">/);

	const rules = [...css.matchAll(/#confirmdlg(\[open\])?\s*\{([^}]*)\}/g)];
	const unscoped = rules.filter((r) => !r[1] && /\bdisplay\s*:/.test(r[2]));
	assert.equal(unscoped.length, 0, "display on bare #confirmdlg would show the closed dialog");
	assert.ok(rules.some((r) => r[1] && /\bdisplay\s*:\s*flex/.test(r[2])), "display: flex applies only under #confirmdlg[open]");
	assert.match(css, /#confirmdlg\[data-danger="true"\] #confirmok \{ background: var\(--error-bg\); color: var\(--error-fg\); border-color: var\(--stop-border\); \}/);

	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
	assert.ok(!view.includes("innerHTML"), "confirm-view.js writes textContent only, never innerHTML");
});

test("a stale queued close event does not cancel a reopened dialog", async () => {
	const { dialog, ok, cancel, confirmAction } = setup(true);
	const p1 = confirmAction({ title: "One" });
	ok.dispatch("click");
	assert.equal(await p1, true);
	// Reopen in the continuation, before the queued close task fires.
	const p2 = confirmAction({ title: "Two" });
	let p2Settled = false;
	void p2.then(() => { p2Settled = true; });
	await tick(); // the stale close task fires here
	assert.equal(p2Settled, false, "stale close must not settle the reopened dialog");
	assert.equal(dialog.open, true);
	cancel.dispatch("click");
	assert.equal(await p2, false);
});

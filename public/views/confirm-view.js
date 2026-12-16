// Styled confirm dialog (PR1-3): one modal dialog replaces every native
// confirm dialog and prompt dialog in the browser client. This module is
// driven through a tiny element surface (textContent/value/hidden/disabled/
// dataset/addEventListener/showModal/close/open/getBoundingClientRect plus
// focus and optional select), so tests can load it with fake elements —
// no browser, no jsdom. It only ever writes textContent, never markup,
// and the returned promise never rejects: several callers discard it.

/** Normalise confirm-dialog options; unknown/empty typeToConfirm -> null, empty inputLabel -> null. */
export function normalizeConfirmOptions(opts) {
	const o = opts ?? {};
	const label = o.confirmLabel === null || o.confirmLabel === undefined || String(o.confirmLabel) === "" ? "OK" : String(o.confirmLabel);
	return {
		title: o.title === null || o.title === undefined ? "" : String(o.title),
		body: o.body === null || o.body === undefined ? "" : String(o.body),
		confirmLabel: label,
		danger: Boolean(o.danger),
		typeToConfirm: typeof o.typeToConfirm === "string" && o.typeToConfirm.length > 0 ? o.typeToConfirm : null,
		inputLabel: typeof o.inputLabel === "string" && o.inputLabel.length > 0 ? o.inputLabel : null,
		initial: o.initial === null || o.initial === undefined ? "" : String(o.initial),
	};
}

/** A type-to-confirm dialog is enabled only on an exact match (no trimming). */
export function confirmEnabled(value, norm) {
	return norm?.typeToConfirm ? value === norm.typeToConfirm : true;
}

/** Bind one confirm dialog to its elements; returns the async confirmAction(opts) entry point. */
export function createConfirmAction({ dialog, title, body, inputRow, inputLabel, input, ok, cancel }) {
	let pending = null;
	let currentNorm = normalizeConfirmOptions({});

	const isTypeMode = () => Boolean(currentNorm.typeToConfirm);
	const isInputMode = () => !isTypeMode() && Boolean(currentNorm.inputLabel);
	const cancelValue = () => (isInputMode() ? null : false);

	function finish(value) {
		if (!pending || pending.settled) return;
		pending.settled = true;
		const resolve = pending.resolve;
		pending = null;
		try { if (dialog.open) dialog.close(); } finally { resolve(value); }
	}

	function okAttempt() {
		if (!pending) return;
		if (isTypeMode() && !confirmEnabled(input.value, currentNorm)) return;
		finish(isTypeMode() ? true : isInputMode() ? input.value : true);
	}

	ok.addEventListener("click", () => okAttempt());
	cancel.addEventListener("click", () => finish(cancelValue()));
	dialog.addEventListener("cancel", (e) => {
		e.preventDefault();
		finish(cancelValue());
	});
	dialog.addEventListener("close", () => {
		// Browsers queue "close" as a task: a stale one from a previous dialog must not
		// cancel a reopened one (open again by the time it fires). A genuine close has open=false.
		if (pending && !dialog.open) finish(cancelValue());
	});
	dialog.addEventListener("click", (e) => {
		if (e.target !== dialog) return;
		const rect = dialog.getBoundingClientRect();
		if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) finish(cancelValue());
	});
	input.addEventListener("input", () => {
		ok.disabled = isTypeMode() ? !confirmEnabled(input.value, currentNorm) : false;
	});
	input.addEventListener("keydown", (e) => {
		if (e.key !== "Enter") return;
		e.preventDefault();
		okAttempt();
	});

	// Not an async function: a pending call must hand back the identical promise object.
	return function confirmAction(opts) {
		if (pending) return pending.promise;
		const norm = normalizeConfirmOptions(opts);
		currentNorm = norm;
		const typeMode = Boolean(norm.typeToConfirm);
		const inputMode = !typeMode && Boolean(norm.inputLabel);
		let resolveFn;
		const promise = new Promise((resolve) => { resolveFn = resolve; });
		pending = { promise, resolve: resolveFn, norm, settled: false };
		try {
			title.textContent = norm.title;
			body.textContent = norm.body;
			inputRow.hidden = !(typeMode || inputMode);
			inputLabel.textContent = norm.inputLabel ?? (typeMode ? `Type ${norm.typeToConfirm} to confirm` : "");
			input.value = norm.initial;
			ok.textContent = norm.confirmLabel;
			ok.disabled = typeMode ? !confirmEnabled(input.value, norm) : false;
			dialog.dataset.danger = norm.danger ? "true" : "false";
			// Open first: focusing a descendant of a closed dialog is a no-op in browsers.
			if (!dialog.open) dialog.showModal();
			if (typeMode || inputMode) {
				input.focus();
				if (typeof input.select === "function") input.select();
			} else if (norm.danger) {
				cancel.focus();
			} else {
				ok.focus();
			}
		} catch {
			// Never throw or wedge: a failed open settles as cancel and clears the pending slot.
			pending = null;
			return Promise.resolve(inputMode ? null : false);
		}
		return promise;
	};
}

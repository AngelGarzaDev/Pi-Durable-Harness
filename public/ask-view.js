// Question cards for ask_user. Pure functions, so tests can load this file without a browser.

// The WebSocket message that answers a question. Returns null when there is nothing to send.
export function answerMessage(question, text) {
	const clean = typeof text === "string" ? text.trim() : "";
	if (!question || !clean) return null;
	return { type: "question.answer", taskId: question.taskId, key: question.key, text: clean };
}

// Option text for a number key ("1"-"3", or numeric 1-3) on a question with options, else null.
// Only the first three options have keys; anything else (out of range, missing/non-array options,
// a non-integer or non-numeric key) answers nothing rather than guessing an option.
export function optionForKey(question, key) {
	const index = typeof key === "number" && Number.isInteger(key) ? key - 1 : typeof key === "string" && /^[1-3]$/.test(key) ? Number(key) - 1 : -1;
	if (index < 0 || index > 2) return null;
	if (!question || !Array.isArray(question.options)) return null;
	const option = question.options[index];
	return typeof option === "string" ? option : null;
}

// Text of the card header: the question itself, a short label for the buttons, and a hint.
export function questionHint(question) {
	return question.options && question.options.length
		? "Pick an option or type your own answer."
		: "Type your answer.";
}

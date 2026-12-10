// Character and word count for the AGENTS.md editor. Pure helpers so the counting can be unit-tested.
// AGENTS.md has no length limit (the old 8000-character cap was removed 2026-12-10); this count is a guide only.
// Characters are counted as string length (UTF-16 code units), the same measure the server used for the old cap.

export function agentsCount(text) {
	const value = typeof text === "string" ? text : "";
	const trimmed = value.trim();
	const words = trimmed === "" ? 0 : trimmed.split(/\s+/).length;
	return { characters: value.length, words };
}

export function agentsCountText(text) {
	const { characters, words } = agentsCount(text);
	return `${characters.toLocaleString("en-US")} characters · ${words.toLocaleString("en-US")} words`;
}

// PhraseCutter (PLAN S1a): first-phrase 5–8 word cut, sentence cuts, code fence,
// link, abbreviations, short-phrase hold, 240-char fallback, cleaning. Pure text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CODE_PHRASE, PhraseCutter, cleanForSpeech } from "../src/voice/phrases.ts";

test("phrases: first phrase cuts at first comma once it has 5 words", () => {
	const c = new PhraseCutter();
	assert.deepEqual(c.push("One two three four five, six seven eight nine ten eleven."), [
		"One two three four five,",
		"six seven eight nine ten eleven.",
	]);
});

test("phrases: first phrase hard-caps at 8 words mid-clause", () => {
	const c = new PhraseCutter();
	assert.deepEqual(c.push("One two three four five six seven eight nine ten."), [
		"One two three four five six seven eight",
	]);
});

test("phrases: incremental snapshots hold until a cut exists", () => {
	const c = new PhraseCutter();
	assert.deepEqual(c.push("Hello there this is"), []);
	assert.deepEqual(c.push("Hello there this is a longer sentence today."), [
		"Hello there this is a longer sentence today.",
	]);
});

test("phrases: later phrases cut at sentence ends", () => {
	const c = new PhraseCutter();
	const out = c.push("One two three four five, six seven eight nine. Ten eleven twelve thirteen fourteen.");
	assert.deepEqual(out, ["One two three four five,", "six seven eight nine.", "Ten eleven twelve thirteen fourteen."]);
});

test("phrases: short first sentence is held, not spoken alone (<=3-word hold)", () => {
	const c = new PhraseCutter();
	assert.deepEqual(c.push("Yes. That is exactly right and it works."), ["Yes. That is exactly right and it works."]);
});

test("phrases: short later sentence is held into the next phrase", () => {
	const c = new PhraseCutter();
	const out = c.push("One two three four five, six seven eight. Yes. This next sentence is long enough to say.");
	assert.equal(out[0], "One two three four five,");
	assert.equal(out[1], "six seven eight. Yes.");
	assert.equal(out[2], "This next sentence is long enough to say.");
	assert.equal(out.length, 3);
});

test("phrases: abbreviation Dr. is not a sentence end", () => {
	const c = new PhraseCutter();
	const out = c.push("One two three four five, Dr. Smith arrived early today. He brought the new results.");
	assert.deepEqual(out, ["One two three four five,", "Dr. Smith arrived early today.", "He brought the new results."]);
});

test("phrases: e.g. does not end the first phrase", () => {
	const c = new PhraseCutter();
	assert.deepEqual(c.push("Use tools, e.g. the hammer, when you need to fix it today."), [
		"Use tools, e.g. the hammer,",
		"when you need to fix it today.",
	]);
});

test("phrases: closed code fence is spoken as the code phrase", () => {
	const c = new PhraseCutter();
	const out = c.push("Look at this output below. ```js\ncode();\n``` That is all for now folks.");
	assert.equal(out[0], "Look at this output below.");
	assert.ok(out[1]?.includes(CODE_PHRASE), `expected code phrase in ${JSON.stringify(out[1])}`);
	assert.ok(!out[1]?.includes("code()"));
});

test("phrases: unclosed fence at finish becomes the code phrase", () => {
	const c = new PhraseCutter();
	assert.deepEqual(c.push("I will show you the code next. ```js\nx("), ["I will show you the code next."]);
	assert.deepEqual(c.finish(), [CODE_PHRASE]);
});

test("phrases: links keep their text and the URL is never cut or spoken", () => {
	const c = new PhraseCutter();
	const out = c.push("Read [the guide](https://example.com/a.b) when you have a moment today please.");
	assert.equal(out.length, 1);
	assert.ok(out[0]?.includes("the guide"));
	assert.ok(!out[0]?.includes("example.com"));
	assert.ok(!out[0]?.includes("https"));
});

test("phrases: finish flushes a short remainder", () => {
	const c = new PhraseCutter();
	assert.deepEqual(c.push("Thanks."), []);
	assert.deepEqual(c.finish(), ["Thanks."]);
});

test("phrases: finish with authoritative final text overrides the snapshot tail", () => {
	const c = new PhraseCutter();
	c.push("One two three four five, six seven");
	assert.deepEqual(c.finish("One two three four five, six seven eight."), ["six seven eight."]);
});

test("phrases: long later phrase falls back to 240 chars at a space", () => {
	const c = new PhraseCutter();
	const words = Array.from({ length: 80 }, () => "word").join(" ");
	const out = [...c.push(`One two three four five, ${words}`), ...c.finish(`One two three four five, ${words}`)];
	assert.equal(out[0], "One two three four five,");
	assert.ok(out.length >= 3);
	for (const phrase of out.slice(1)) assert.ok(phrase.length <= 240, `phrase too long: ${phrase.length}`);
	assert.ok(out.join(" ").includes("word word"));
});

test("phrases: cleanForSpeech strips markdown, tags, urls and keeps code words", () => {
	assert.equal(cleanForSpeech("**bold** [link](https://x.example) https://y.example `code` <laugh> # head"), "bold link code head");
	assert.equal(cleanForSpeech("## Title\n- item one\n> quoted words"), "Title item one quoted words");
});

test("phrases: later phrases cap at 240 chars even inside a long sentence", () => {
	const c = new PhraseCutter();
	const long = "word ".repeat(80).trim();
	const out = c.push(`One two three four five six. ${long} more words here now.`);
	assert.equal(out[0], "One two three four five six.");
	assert.ok(out.length > 1 && out[1].length <= 240, `second phrase capped at 240, got ${out[1]?.length}`);
});

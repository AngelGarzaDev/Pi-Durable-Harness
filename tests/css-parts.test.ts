// PR2-2 shared CSS parts + static application: .btn/.btn-primary/.btn-ghost/.btn-danger/.btn-sm
// mirror their source rules in app.css (with no size declaration on the box variants, so
// element/ID rules keep winning), and index.html applies them only where the card lists.
// Static pins on the three public files; no DOM execution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const css = readFileSync(join(root, "public/app.css"), "utf8");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const app = readFileSync(join(root, "public/app.js"), "utf8");

function count(src: string, needle: string): number {
	return needle === "" ? 0 : src.split(needle).length - 1;
}

function ruleBody(re: RegExp, label: string): string {
	const m = css.match(re);
	assert.ok(m, `${label} rule exists in app.css`);
	return m[1];
}

function buttonTag(id: string): string {
	const m = html.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`));
	assert.ok(m, `#${id} button tag exists in index.html`);
	return m[0];
}

test(".btn mirrors the base button rule exactly, with no font-size on any box variant", () => {
	const base = ruleBody(/^button \{([^}]*)\}/m, "base button");
	const btn = ruleBody(/^\.btn \{([^}]*)\}/m, ".btn");
	assert.equal(btn, base, ".btn carries the base button declarations verbatim");
	for (const sel of [".btn", ".btn-primary", ".btn-ghost", ".btn-danger"]) {
		const body = ruleBody(new RegExp(`^\\${sel} \\{([^}]*)\\}`, "m"), sel);
		assert.doesNotMatch(body, /font-size/, `${sel} sets no font-size (element/ID sizes must keep winning)`);
	}
});

test(".btn-primary mirrors the accent submit rule; .btn-ghost mirrors #top .ghost minus its size", () => {
	const submit = ruleBody(/\.settings-form button\[type="submit"\] \{([^}]*)\}/, ".settings-form submit");
	assert.equal(ruleBody(/^\.btn-primary \{([^}]*)\}/m, ".btn-primary"), submit, ".btn-primary carries the accent declarations verbatim");
	assert.match(css, /^\.btn-primary:hover:not\(:disabled\) \{ background: var\(--accent-hover\); border-color: transparent; \}/m, "primary hover mirrors the accent hover");
	const ghostSource = ruleBody(/#top \.ghost \{([^}]*)\}/, "#top .ghost");
	assert.equal(
		ruleBody(/^\.btn-ghost \{([^}]*)\}/m, ".btn-ghost"),
		ghostSource.replace("font-size: var(--fs-secondary); ", ""),
		".btn-ghost carries the #top .ghost declarations minus the size declaration",
	);
	assert.match(css, /#top \.ghost \{/, "the #top .ghost rule itself stays unchanged");
});

test(".btn-danger carries the #wsdelete err colours and the err-hover hover", () => {
	assert.equal(
		ruleBody(/^\.btn-danger \{([^}]*)\}/m, ".btn-danger"),
		" background: var(--error-bg); color: var(--err); border-color: var(--delete-border); ",
		".btn-danger: error background, #wsdelete colour and border",
	);
	assert.match(css, /^\.btn-danger:hover:not\(:disabled\) \{ color: var\(--err-hover\); \}/m, "danger hover uses --err-hover");
	assert.doesNotMatch(css, /^#wsdelete \{/m, "PR8-1: the #wsdelete ID rule is deleted; its two declarations are a strict subset of .btn-danger above");
});

test("btn btn-primary is applied exactly four times, never on the already-primary buttons", () => {
	assert.equal(count(html, "btn btn-primary"), 4, "exactly four btn btn-primary applications");
	for (const text of ["Unlock", "Save instructions", "Add schedule"]) {
		assert.ok(html.includes(`<button type="submit" class="btn btn-primary">${text}</button>`), `${text} submit is primary`);
	}
	assert.ok(buttonTag("wsrename").includes('class="btn btn-primary"'), "#wsrename is primary");
	for (const id of ["new", "send", "confirmok", "wssaveall"]) {
		assert.doesNotMatch(buttonTag(id), /btn-primary/, `#${id} is already primary by its own rule and gets no class`);
	}
});

test("btn btn-danger is applied exactly twice: #wsdelete and #deletechat; #stop untouched", () => {
	assert.equal(count(html, "btn btn-danger"), 2, "exactly two btn btn-danger applications");
	assert.ok(buttonTag("wsdelete").includes('class="btn btn-danger"'), "#wsdelete carries the danger class (its ID rule is deleted in PR8-1)");
	assert.ok(buttonTag("deletechat").includes('class="btn btn-danger"'), "#deletechat gains the danger class");
	assert.equal(buttonTag("stop"), '<button type="button" id="stop" title="Stop the current answer">', "#stop markup is untouched");
});

test("btn-ghost is appended to the existing ghost class on exactly the nine sidebar and header buttons", () => {
	assert.equal(count(html, "btn-ghost"), 9, "exactly nine btn-ghost applications (four sidebar + five #top)");
	for (const id of ["railbtn", "chatsclose", "railnew", "globalbtn"]) {
		assert.ok(buttonTag(id).includes('class="ghost btn-ghost"'), `#${id} appends btn-ghost to its ghost class`);
	}
	for (const id of ["chatsbtn", "chatpanelbtn", "focusbtn"]) {
		assert.ok(buttonTag(id).includes('class="ghost btn-ghost"'), `#${id} appends btn-ghost to its ghost class`);
	}
	assert.ok(buttonTag("ctxring").includes('class="ghost ringbtn btn-ghost"'), "#ctxring appends btn-ghost to its ghost ringbtn classes");
	assert.equal(buttonTag("modelchip"), '<button type="button" id="modelchip" class="ghost chipbtn btn-ghost" hidden>', "#modelchip appends btn-ghost to its ghost chipbtn classes");
});

test(".btn-sm is defined with a token size and applied nowhere static", () => {
	assert.match(css, /^\.btn-sm \{ padding: \.2rem \.55rem; font-size: var\(--fs-sm\); \}/m, ".btn-sm defined (smaller padding, --fs-sm token)");
	assert.equal(count(html, "btn-sm"), 0, "btn-sm appears zero times in index.html (PR3 applies it)");
});

test("overline parts apply to the settings-nav-heading and opt-title divs, the five folder h3s, the PR8-1 h4/label sites and the GP4 GitHub repos h4", () => {
	assert.match(css, /^\.overline \{ font-size: var\(--fs-xs\); font-weight: 600; letter-spacing: \.08em; text-transform: uppercase; color: var\(--muted\); \}/m, ".overline rule");
	assert.match(css, /^\.overline-faint \{ color: var\(--faint\); \}/m, ".overline-faint rule");
	assert.equal(count(html, 'class="settings-nav-heading overline overline-faint"'), 4, "four nav headings gain overline overline-faint");
	assert.equal(count(html, 'class="opt-title overline"'), 5, "five opt-title divs gain overline");
	assert.equal(count(html, 'class="overline"'), 11, "eleven class=\"overline\" sites: five folder h3s (Files upload h3 removed 2026-12-20), four settings h4s (the GP4 GitHub repos h4 joins the three), #instrform label and #schedform Prompt label (the four sched .opt labels gain opt overline instead)");
	// The pre-existing rules stay for their own padding/margin.
	assert.match(css, /\.settings-nav-heading \{ color: var\(--faint\);/, ".settings-nav-heading rule unchanged");
	assert.match(css, /#chatpanel \.opt-title \{ padding: \.3rem \.5rem \.4rem;/, "#chatpanel .opt-title rule unchanged");
});

test("the switch selector rides on all five grouped rules and class=switch on the four folder checkboxes plus the debug toggle", () => {
	assert.equal(count(css, 'input[type="checkbox"].switch'), 5, "input[type=checkbox].switch appended in all five grouped switch rules");
	// GUI audit: the About panel debug-metrics checkbox joins the switches (was a native checkbox among switches).
	assert.equal(count(html, 'class="switch"'), 5, "exactly five class=switch in index.html (four folder + debug)");
	assert.match(html, /<input type="checkbox" id="debugmetrics" class="switch">/, "#debugmetrics carries class=switch");
	for (const id of ["wsvoice", "wsinternet", "wspushallow", "wscodemode"]) {
		const m = html.match(new RegExp(`<input type="checkbox" id="${id}" class="switch">`));
		assert.ok(m, `#${id} carries class="switch"`);
	}
	const weekdays = [...html.matchAll(/<input type="checkbox" class="schedwd"[^>]*>/g)];
	assert.equal(weekdays.length, 7, "the seven .schedwd weekday checkboxes are still there");
	for (const tag of weekdays) assert.doesNotMatch(tag[0], /switch/, "no .schedwd checkbox gains the switch class");
});

test("the card look is shared by the exact selector list, declarations unchanged", () => {
	assert.match(
		css,
		/^\.question,\.card-question,\.card-push,\.card-queued \{ background: var\(--question-bg\); border: 1px solid var\(--question-border\); border-radius: var\(--radius-lg\); padding: \.7rem \.9rem; margin: \.5rem 0; \}/m,
		"card selector is exactly .question,.card-question,.card-push,.card-queued (PR8-1 drops the bare .card token)",
	);
	assert.match(css, /^\.question\.done \{ opacity: \.55; \}/m, ".question.done unchanged");
	assert.match(css, /^\.queued-card \{ opacity: \.85; \}/m, ".queued-card unchanged");
});

test("MCP state spans gain status-chip in app.js and app.css defines it", () => {
	assert.match(css, /^\.status-chip \{ font-weight: 600; \}/m, ".status-chip rule near the #mcplist state rules");
	assert.ok(app.includes('state.className = "status-chip state-" + s.state;'), "app.js MCP state line carries status-chip");
});

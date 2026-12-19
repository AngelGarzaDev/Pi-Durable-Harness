// Markdown for assistant messages: marked turns the text into HTML, DOMPurify removes anything unsafe.
// Raw HTML in the answer is not trusted and is stripped; links open in a new tab without window.opener.
import { marked } from "../vendor/marked.esm.js";
import DOMPurify from "../vendor/purify.es.mjs";

/** @type {(dirty: string, cfg?: { FORBID_TAGS?: string[]; FORBID_ATTR?: string[] }) => string} */
const sanitizeHtml = DOMPurify.sanitize; // PR7-6 CI fix: the vendor bundle declares sanitize(dirty) and reads arguments[1]; TS7 infers the 1-arg arity, so bind the real 2-arg surface here

marked.use({ gfm: true, breaks: true });
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
	if (node.tagName !== "A") return;
	const href = (node.getAttribute("href") ?? "").trim();
	if (!href || href.startsWith("#")) return; // fragment/empty anchors stay in-page (href trimmed: " #frag" is still a fragment); no new tab
	node.setAttribute("target", "_blank");
	node.setAttribute("rel", "noopener noreferrer");
});

// Fetch-capable / interactive markup is dropped, not just <img>: DOMPurify's defaults allow
// svg <image>, video/audio posters and autoplay, and form/input/submit controls, any of
// which would make the browser fetch attacker URLs or render a spoofed form in a transcript.
// Reviewer follow-up: the style attribute is URI-safe in DOMPurify's defaults, so
// style="background:url(...)" fetches on render; the style element allows CSS injection
// with url()/@font-face fetches; svg feImage href fetches like the banned svg image.
// Marked's own output (headings, lists, tables, code, links, blockquotes) uses none of these.
const FORBID_TAGS = ["img", "image", "video", "audio", "source", "track", "form", "input", "button", "select", "textarea", "iframe", "object", "embed", "style", "feImage"];
const FORBID_ATTR = ["poster", "background", "autoplay", "style"];

export function renderMarkdown(text) {
	return sanitizeHtml(marked.parse(String(text ?? ""), { async: false }), { FORBID_TAGS, FORBID_ATTR });
}

// Adds a copy button to every code block inside the given element.
export function enhanceCode(root) {
	for (const pre of root.querySelectorAll("pre")) {
		if (pre.parentElement?.classList.contains("codewrap")) continue;
		const wrap = document.createElement("div");
		wrap.className = "codewrap";
		pre.replaceWith(wrap);
		const button = document.createElement("button");
		button.type = "button";
		button.className = "copy";
		button.textContent = "Copy";
		let copyTimer;
		button.onclick = async () => {
			try {
				await navigator.clipboard.writeText(pre.innerText);
				button.textContent = "Copied";
			} catch {
				button.textContent = "Copy failed";
			}
			clearTimeout(copyTimer);
			copyTimer = setTimeout(() => (button.textContent = "Copy"), 1500);
		};
		wrap.append(button, pre);
	}
}

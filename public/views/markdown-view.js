// Markdown for assistant messages: marked turns the text into HTML, DOMPurify removes anything unsafe.
// Raw HTML in the answer is not trusted and is stripped; links open in a new tab without window.opener.
import { marked } from "../vendor/marked.esm.js";
import DOMPurify from "../vendor/purify.es.mjs";

/** @type {(dirty: string, cfg?: { FORBID_TAGS?: string[] }) => string} */
const sanitizeHtml = DOMPurify.sanitize; // PR7-6 CI fix: the vendor bundle declares sanitize(dirty) and reads arguments[1]; TS7 infers the 1-arg arity, so bind the real 2-arg surface here

marked.use({ gfm: true, breaks: true });
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
	if (node.tagName === "A") {
		node.setAttribute("target", "_blank");
		node.setAttribute("rel", "noopener noreferrer");
	}
});

export function renderMarkdown(text) {
	// Images are dropped: an answer must not make the browser fetch arbitrary URLs (tracking, mixed content).
	return sanitizeHtml(marked.parse(String(text ?? ""), { async: false }), { FORBID_TAGS: ["img"] });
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

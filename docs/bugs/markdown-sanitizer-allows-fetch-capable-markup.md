# Markdown sanitizer allows fetch-capable and interactive markup

- **Status:** fixed 2026-12-17 (source-pin tests; DOMPurify needs a browser DOM so it cannot run under node --test)
- **Reported:** 2026-12-17 by agent_a (GUI audit G1, narrow message-rendering sweep)
- **Severity:** high — assistant output could make the browser fetch arbitrary URLs (tracking/beaconing) or render a spoofed form inside the transcript
- **Area:** public/views/markdown-view.js (renderMarkdown, used for every assistant message body)
- **Fixed in:** agent/a-gui-audit

## Symptom

`renderMarkdown` forbade only the `img` tag (`FORBID_TAGS: ["img"]`). DOMPurify 3.5.0's default
allowlist passed through other fetch-capable or interactive markup that marked passes through
as raw HTML:

- `<svg><image href="https://…"/></svg>` — svg image fetches on render (the exact tracking
  fetch the `img` ban was meant to stop, via a different tag).
- `<video poster="…">`, `<audio>`, `<source>`, `<track>` — poster/autoplay fetches.
- `<form action="https://…"><input …>` (and button/select/textarea) — a spoofed credential
  form rendered inside a transcript.
- `iframe`/`object`/`embed` — nested external content documents.

## Fix

`FORBID_TAGS` in `public/views/markdown-view.js` now also forbids `image`, `video`, `audio`,
`source`, `track`, `form`, `input`, `button`, `select`, `textarea`, `iframe`, `object`,
`embed`, and `FORBID_ATTR` forbids `poster`, `background`, `autoplay`. Marked's own output
uses none of these tags/attrs, so legitimate markdown is unaffected. In the same pass the
link hook no longer forces `target="_blank"` on empty or `#fragment` anchors.

## Tests

- `tests/markdown-sanitize.test.ts`: source pins for the forbid lists, their use in the
  sanitize call, and the fragment/empty-anchor exemption in the link hook.

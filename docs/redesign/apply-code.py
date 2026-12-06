#!/usr/bin/env python3
"""Step 2 of docs/redesign/MAIN-AREA-REDESIGN.md: the JavaScript and server edits.

Run once from the repo root, after `node docs/redesign/build.mjs --apply`:

    python3 docs/redesign/apply-code.py

It edits public/app.js, public/tool-view.js and src/server.ts, and copies the new
module and the new tests into place. Every edit checks that the text it replaces
is present exactly once; if not, it stops before writing anything, and the edit must
then be done by hand as described in the plan (section 5).
"""
import re
import shutil

out = {}

# ---- public/app.js
s = open("public/app.js").read()


def rep(old, new):
    global s
    assert s.count(old) == 1, f"expected exactly one match in public/app.js for: {old!r} (found {s.count(old)})"
    s = s.replace(old, new)


# 5.1 imports
rep('import { collapsePlan, expandLabel } from "./tool-view.js";', 'import { toolSummary } from "./tool-view.js";')
rep('import { workingText } from "./working-view.js";',
    'import { workingText } from "./working-view.js";\nimport { statusState } from "./status-view.js";')

# 5.2 setStatus: one place writes the status text and its state
SET = 'function setStatus(text) {\n\tstatus.textContent = text;'
rep('const status = document.getElementById("status");\n',
    'const status = document.getElementById("status");\n'
    '// The header status: text plus a coloured dot (data-state is read by the CSS).\n'
    + SET + '\n\tstatus.dataset.state = statusState(text);\n}\n')
head, tail = s.split(SET, 1)
conv = lambda part: re.sub(r"status\.textContent = (.*);", r"setStatus(\1);", part)
s = conv(head) + SET + conv(tail)
assert s.count("status.textContent = ") == 1

# 5.3 body.busy while a run is in progress
rep('\tel.hidden = !text;\n\tif (text) document.getElementById("workingtext").textContent = text;',
    '\tel.hidden = !text;\n'
    '\t// Steer and Stop are only shown while a run is in progress (CSS: body:not(.busy)).\n'
    '\tdocument.body.classList.toggle("busy", !!text);\n'
    '\tif (text) document.getElementById("workingtext").textContent = text;')

# 5.4 tool rows and render(): taken from the "COPY" block in docs/redesign/mock.js
a = s.index("// A long tool-call or tool-result block shows a preview and a button")
b = s.index("// Folders the person has collapsed in the sidebar")
mock = open("docs/redesign/mock.js").read()
block = mock[mock.index("// COPY (public/app.js): one tool call"):mock.index("// ---- stand-in data below")]
block = block.replace(
    "// COPY (public/app.js): one tool call or result as a one-line row that opens to the full text.",
    "// One tool call or result: a one-line row that opens to the full text.")
block = block.replace("// COPY (public/app.js): replaces render().\n", "")
s = s[:a] + block + s[b:]

# 5.5 the Chat options popover closes on a click outside it and on Escape
rep('document.getElementById("compact").onclick',
    '// Chat options popover: a <details> in the header. A click outside it, or Escape, closes it.\n'
    'const chatSettings = document.getElementById("chatsettings");\n'
    'document.addEventListener("click", (e) => { if (chatSettings.open && !e.target.closest("#chatsettings")) chatSettings.open = false; });\n'
    'document.addEventListener("keydown", (e) => { if (e.key === "Escape" && chatSettings.open) chatSettings.open = false; });\n'
    'document.getElementById("compact").onclick')
out["public/app.js"] = s

# ---- public/tool-view.js: add toolSummary (collapsePlan and expandLabel stay; their tests stay)
t = open("public/tool-view.js").read()
assert "export function toolSummary" not in t, "public/tool-view.js already has toolSummary"
t += '''
/** The one-line text shown on a closed tool row: the first non-empty line, trimmed and cut to max characters. */
export function toolSummary(text, max = 160) {
	const line = String(text ?? "").split("\\n").map((l) => l.trim()).find((l) => l) ?? "";
	return line.length > max ? line.slice(0, max) + "…" : line;
}
'''
out["public/tool-view.js"] = t

# ---- src/server.ts: the server only serves files named in PUBLIC_FILES
v = open("src/server.ts").read()
assert v.count('"working-view.js"') == 1 and '"status-view.js"' not in v
out["src/server.ts"] = v.replace('"working-view.js"', '"working-view.js", "status-view.js"')

for path, text in out.items():
    open(path, "w").write(text)
    print("edited", path)
for src, dst in [("docs/redesign/files/status-view.js", "public/status-view.js"),
                 ("docs/redesign/files/status-view.test.ts", "tests/status-view.test.ts"),
                 ("docs/redesign/files/main-area.test.ts", "tests/main-area.test.ts")]:
    shutil.copyfile(src, dst)
    print("copied", dst)

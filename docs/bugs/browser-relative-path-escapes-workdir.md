# Bug: Browser file commands accept `../` relative paths, escaping the per-chat work dir

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17 (runner/browser-client.ts planBrowserArgs .. refusal; tests/runner-browser.test.ts)
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH3)
- **Severity:** medium — cross-chat read/write inside the browser container via relative traversal in screenshot/pdf/download/upload paths
- **Area:** browser arg planning (`runner/browser-client.ts`, `planBrowserArgs`), browser container (`browser/server.ts`)

## Symptom

For the file commands (`screenshot`, `pdf`, `download`, `upload`), only `/workspace/...` paths are rewritten and only absolute non-`/workspace` paths are refused. Any other value — including `../<sibling-session>/x.png` or `a/../../x` — is passed to agent-browser unchanged, where it resolves against the per-chat work dir (`cwd`), escaping it into sibling chats' work dirs in the browser container. Writes plant files in another session's dir (persisting silently, never collected as artifacts); an `upload` path reads a sibling's staged file and attaches it to the page.

## Evidence

- `runner/browser-client.ts:83-86`: `if (value.startsWith("/") && !value.startsWith("@")) return error; rewritten.push(arg);` — relative values fall through verbatim.
- `browser/server.ts:48-63`: runs with `cwd` = `/tmp/agent-browser-work/<session>` (`runner/browser.ts` `execFile(cwd: opts.cwd)`).
- Artifact collection only snapshots the own work dir (`browser/server.ts:61-69`), so escaped writes are invisible to the caller but persist.
- The app layer passes args verbatim (`src/integrations/browser.ts:27-37`).
- No relative-traversal test for `planBrowserArgs` (`tests/runner-browser.test.ts` covers artifact `../evil.txt` runner-side only).

## Cause / open suspects

The planner validates absolute and `/workspace` paths but never rejects relative paths containing `..` segments, so the container `cwd` becomes a traversable base.

## Verification plan

Unit tests on `planBrowserArgs`: `screenshot ../x.png`, `download <url> ../../y`, `--path=../z` forms are refused; plain relative names (`shots/a.png`), `./a.png`, flags, selectors and http(s) URLs (including `..` in a URL path) still pass. Blast radius is container-bounded (browser service has no workspace volume or secrets), but cross-chat integrity inside the container is the model's to abuse today.

## Resolution

Fixed: `planBrowserArgs` now refuses any non-URL, non-@ file-arg value containing a `..` path segment (including `--flag=../x` forms) with `browser file path must not escape the work directory`, since relative args run with the per-chat work dir as cwd in the browser container. Plain relative paths and http(s) URLs containing `..` stay allowed. Regression tests in tests/runner-browser.test.ts; suite 23/23 pass with the snapshot fix; typecheck pass.

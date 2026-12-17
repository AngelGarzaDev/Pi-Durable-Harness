# Bug: Browser artifact snapshot flattens nested paths and collides same-named files

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17 (browser/snapshot.ts snapshotDir; browser/server.ts wiring; tests/browser-snapshot.test.ts)
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH3)
- **Severity:** low — artifacts from subdirectories land at the folder root (or collide), silently misplacing model output
- **Area:** browser container artifact collection (`browser/server.ts`, `snapshot`)

## Symptom

A screenshot/pdf/download written to a subdirectory of the work dir (e.g. `/workspace/<folder>/shots/a.png`) comes back as artifact `a.png` and is written to the folder root instead of `shots/`. Two same-named files in different subdirs collide in the snapshot map, so one overwrites the other's entry.

## Evidence

- `browser/server.ts:29-37`: recursion calls `snapshot(p, out)` and keys by `relative(dir, p)` *of the recursive call*, discarding the parent prefix — `sub/shot.png` is keyed `shot.png`.
- Collection at `:68` then reads `join(work, rel)` with the flattened key — the wrong parent.
- Runner-side scope checks still hold (no escape off the host side); the path is just wrong.
- No test exercises `browser/server.ts` snapshot (not exported; `tests/browser-container.test.ts` is string-matching only).

## Cause / open suspects

The recursive helper recomputes `relative` against each subdir instead of the snapshot root.

## Verification plan

Extract the snapshot walk into a small testable module (or export it) and unit test with nested temp dirs: `sub/a.png` keys as `sub/a.png`, same-named files in two subdirs both survive, changed-file detection across runs still works.

## Resolution

Fixed: snapshot logic extracted to browser/snapshot.ts `snapshotDir(root,maxBytes)`, keying files by path relative to the work-dir ROOT (the old inline recursion keyed by each subdirectory, flattening nested paths and colliding same-named files). browser/server.ts now uses it for before/after artifact diffs. New tests/browser-snapshot.test.ts covers nested keys/non-collision, size cap, missing dir; combined suite 23/23 pass; typecheck pass.

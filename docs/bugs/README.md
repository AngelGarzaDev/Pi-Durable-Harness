# Bug reports in `docs/bugs/`

One file per bug, in this folder. This file (`README.md`) is exempt — it
defines the format, it is not a bug. The dated collections
(`docs/BUGS-YYYY-MM-DD.md`, `docs/BUGS.md`) are legacy summaries; new bugs
go in `docs/bugs/<slug>.md`, not into those files.

## Filename

- Kebab-case slug naming the bug, e.g. `decompress-not-used.md`.
- The filename is a **permanent ID**: never rename it when the status
  changes (a file named `...-open.md` that later closes keeps its name).
  Other docs, commits, and code comments may link to it by name.

## Standard header

Immediately after the `# Bug: <short title>` line, in this order:

```markdown
- **Status:** open | fixed | closed — plus the date and how it was verified when not open
- **Reported:** YYYY-MM-DD by <agent or user> (<chat ref or context, if known>)
- **Severity:** low | medium | high — one short clause saying why
- **Area:** component and the main files involved
- **Fixed in:** PR/commit/branch that fixed it, or `—` while unfixed/unknown
```

Rules:

- `Status` is the current truth. Update it when the bug is fixed or
  closed, and append a dated `## Resolution` section with the evidence —
  don't silently rewrite the original report.
- `Severity: not recorded in the original report` is acceptable for
  legacy files; don't invent a severity retroactively. New reports must
  state one.
- Keep the investigation narrative below the header under whatever
  headings fit (Symptom, Evidence, Cause, Verification, …). The header
  standardises the metadata, not the prose.
- If working on the bug also creates a PLAN.md item, link it in the body
  (Related work) — the bug file and the plan item are complements, not
  duplicates.

## Template for a new bug

```markdown
# Bug: <short title>

- **Status:** open
- **Reported:** YYYY-MM-DD by <agent_a|agent_b|agent_c|user> (<context>)
- **Severity:** medium — <one clause>
- **Area:** <component, main files>

## Symptom

## Evidence

## Cause / open suspects

## Verification plan
```

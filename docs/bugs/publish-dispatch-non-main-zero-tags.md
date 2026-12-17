# Bug: Manual workflow_dispatch publish from a non-main branch gets zero image tags

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH3)
- **Severity:** low — dispatched preview publishes from feature branches silently publish nothing (or fail downstream), contradicting the workflow's own header
- **Area:** `.github/workflows/publish-images.yml`, `tests/publish-images.test.ts`

## Symptom

The workflow header promises "`workflow_dispatch` -> same preview tags for the chosen ref", but the `main` and `sha-` tags are enabled only for `refs/heads/main`. Dispatching from any other branch (the natural way to preview-publish a feature branch) yields no tags at all, so build-push/sign have nothing to publish.

## Evidence

- `.github/workflows/publish-images.yml:3-6` header promise vs `:104-105`: `type=raw,value=main,enable=${{ github.ref == 'refs/heads/main' }}` and the `type=sha` line with the same enablement.
- Semver tags (`:100-103`) are tag-only and unaffected; push-to-main is unaffected.
- `tests/publish-images.test.ts` asserts tag patterns but not dispatch enablement.

## Cause / open suspects

Enablement keyed purely on ref, with no `workflow_dispatch` case: main-branch dispatch works (ref is main), branch dispatch produces an empty tag list.

## Verification plan

Pin test: the `sha-` tag line also enables on `workflow_dispatch` (an immutable per-commit preview tag is safe for any ref), while the mutable `main` tag stays main-only. Header comment already describes this behaviour — make the workflow match it.

## Resolution

Fixed on `agent/a-bug-hunt-2026-12-17`: the `sha-` tag in `.github/workflows/publish-images.yml` is now also enabled on `workflow_dispatch` (`github.ref == main || github.event_name == workflow_dispatch`); the `main` tag stays main-only. Pinned in `tests/publish-images.test.ts`.

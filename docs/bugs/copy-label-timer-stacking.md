# Bug: Stacked copy-label timers revert "Copied" early on double-click

- **Status:** open
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH4 suspect)
- **Severity:** low — cosmetic: rapid repeated Copy clicks show the label reverting early; no functional impact
- **Area:** code-block copy button (`public/views/markdown-view.js`, `enhanceCode`)

## Symptom

Each Copy click schedules an unconditional 1.5s `setTimeout` resetting the label to "Copy". Clicking again within 1.5s leaves the first timer alive, which reverts the label while the second click's "Copied" should still be showing.

## Evidence

- `public/views/markdown-view.js:33-40`: `button.onclick` awaits clipboard (guarded) then `setTimeout(() => (button.textContent = "Copy"), 1500)` with no handle kept or cleared.

## Cause / open suspects

Per-click timers are stacked instead of one reset timer per button.

## Verification plan

Source-pin test: the handler clears the previous timer before scheduling a new one (one timer per button, closure-scoped).

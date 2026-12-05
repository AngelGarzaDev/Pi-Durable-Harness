# STATE (2026-12-05)

agent_b: pinned folders (branch agent/b-pin-folders, from origin/main dc01a52).
Pin button per folder in the sidebar; pinned folders go to the top and reorder with up/down arrows. Stored server-side in DATA_DIR/folder-pins.json.

## Current task
Commit, push to origin (agent/b-pin-folders), open a PR. Merge only after tests pass.

## How to run
- npm run typecheck && npm test (528 tests; 6 skipped by design)
- Dev deploy: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz returns ok.

## Known / open
- Browser check of pin and arrows not done (needs sign-in). Check: pin a folder, reorder, reload page, pins stay.
- Working tree was on agent/b-workspace-location when this started; that branch is untouched.

## Needs you
- Deploy dev to see the pin buttons.

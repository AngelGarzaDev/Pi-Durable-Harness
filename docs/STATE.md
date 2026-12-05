# STATE (2026-12-05)

agent_b: branch agent/b-truenas-ssh-bug. Threads investigation: step 1 done, step 2 waiting on the user.

## Current task
Threads plan (see docs/NOTES.md, "threads step 1 result"). Step 1 done (fb0b231): fake-endpoint test shows a continue omits tools by design. Step 2 (live check that the server keeps tools across a continue) needs one paid call on claude-haiku-5-5. Waiting for the user's go-ahead.

## How to run
- npm run typecheck && npm test (529 tests; 523 pass, 6 skipped: bwrap, ssh-keygen, python3 missing here)
- Threads test alone: node --import tsx --test tests/threads-tools.test.ts
- Dev deploy: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz returns ok.

## Known / open
- Threads are OFF in the app (src/harness.ts:41). Not the cause of the token-limit hit. Growth comes from full-history resend.
- One intermittent failure in delete-chat-ws seen once in full suite; did not recur in two runs.
- Not pushed. Branch has commits from this session (eb115d3 .. fb0b231).

## Needs you
- Go-ahead for the one live call (step 2), or say no and I will stop at step 1.
- Whether to push the branch to origin.
- Whether to lower the context limit for heavily used chats (settings bar).

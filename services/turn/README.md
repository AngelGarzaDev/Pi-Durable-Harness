# Smart Turn end-of-turn service (V0-4)

An internal-only HTTP service that answers one question about a piece of speech audio:
**has the speaker finished their turn?** It runs Pipecat Smart Turn v3 (semantic VAD)
in the app's own compose stack beside the app, reached by service name
(`http://turn:8000`) when `TURN_SERVICE_URL` is set. Nothing calls it yet — T1 wires the
client (`src/integrations/turn.ts`) into the voice socket.

## API

| Route | Body | Response |
|---|---|---|
| `GET /health` | — | `{"status": "ok"}` once the model is loaded (loads before listen) |
| `POST /v1/turn` | raw 16 kHz mono PCM16; last 8 s used, zero-padded at the start when shorter | `{"done": bool, "probability": 0.0-1.0}` where `done = probability > 0.5` |

Errors: empty or odd-length audio -> 400; body over 1 MiB -> 413; anything else -> 404/500
JSON. The client treats every failure as "done" (silence-only endpointing fallback), so a
service error can never hang endpointing; this service still errors loudly in its own logs.

## Model pin (fetched at image build, never committed)

- Hugging Face: `pipecat-ai/smart-turn-v3` @ `f766f81d3cfdf7737ac64aad813d91bbfd56bf93`
  (BSD-2-Clause), file `smart-turn-v3.2-cpu.onnx` (8,679,182 bytes, int8 CPU),
  sha256 `2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f`
  (verified in the Dockerfile build).
- Upstream inference reference: `pipecat-ai/smart-turn` @
  `4e12f2bbef04e47c348836f57100885f6973a5ae`, `inference.py` — truncate to the last 8 s,
  WhisperFeatureExtractor(`chunk_length=8`) features, ONNX `input_features`,
  probability = `outputs[0][0]`, done when probability > 0.5.
- Feature extraction in `app.py` is a numpy reimplementation of that Whisper log-mel
  extraction (80 mels, n_fft=400, hop=160, reflect-centred STFT dropping the last frame,
  log10 clamped at max-8, then mean/std normalisation), so the image needs no
  transformers/torch. Pinned comparison numbers: see "Verification" below.

## Run

Via compose (own slot project name required):

```
docker compose -p pi-durable-web-c up -d turn
docker compose -p pi-durable-web-c ps turn   # health: healthy
```

Or standalone for tests: `docker build -t pdw-turn services/turn` then
`docker run --rm -p 127.0.0.1:8000:8000 pdw-turn`.

## Service test (manual, not part of npm test)

`test_service.py` posts the two committed sample clips in `tests/fixtures/`
(finished utterance vs the same speech cut mid-sentence) to a running service and asserts
finished -> done, cut -> not done:

```
TURN_TEST_URL=http://127.0.0.1:8000 python3 test_service.py
```

Sample-clip provenance: PENDING-RECORD (filled from the verified fixtures).

## Verification recorded for this card

PENDING-RECORD (filled from the docker build + service test run on the claimant's slot).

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

Errors: empty or odd-length audio or missing/invalid Content-Length -> 400; body over 1 MiB -> 413; service busy (more than 4 concurrent checks) -> 503; anything else -> 404/500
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
  extraction (80 mels, n_fft=400, hop=160, waveform mean/std normalisation first,
  then reflect-centred STFT dropping the last frame, log10 clamped at max-8,
  then (log+4)/4 scaling), so the image needs no transformers/torch. Pinned comparison numbers: see "Verification" below.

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

Sample-clip provenance: both clips derive from `samples/jfk.wav` in the
[whisper.cpp](https://github.com/ggml-org/whisper.cpp) repo (16 kHz mono PCM16, 11 s:
"And so my fellow Americans, ask not what your country can do for you, ask what you can
do for your country.") — a public-domain recording of a US federal speech.
`finished.wav` is samples 48000-176000 (the last 8 s, ending at the recording end, sentence
complete; sha256 51a762c9eeef2d1d08e3ee89be40c11bdbe2b9b58e258ca3bafad18802cc196c).
`cut.wav` is samples 0-80000 (the first 5 s, ending mid-sentence; sha256
6f7b022b4670ddcad48cf097e3cc60c8ba54bd15d6a73b3ea776cadbf0b8d610). Recorded probabilities
with the pinned model: transformers and numpy extractors identical in the experiment venv
(finished 0.758 done, cut 0.058 not done); the Docker service test (onnxruntime 1.22.0)
gave finished 0.634 done, cut 0.041 not done — same decisions, version-level numeric drift.

## Verification recorded for this card

Docker service test on htpc (claimant slot project pi-durable-web-c): image builds
(python:3.12-slim, model sha256 verified in-build), `test_service.py` against the standalone
container: health PASS, finished -> done (0.634), cut -> not done (0.041), empty -> 400 —
all pass, exit 0. Latency on that shared host: 72-116 ms per /v1/turn call (5 runs), inside
the client's 300 ms timeout. Compose: `docker compose -p pi-durable-web-c config -q` OK,
`up -d turn` healthy, reachable by service name from the tools and private networks, not
from an unrelated network, no published port; torn down afterwards (no volumes).
Extractor parity (measured on htpc, transformers 5.27.1 + onnxruntime 1.32.0 venv): this
service's numpy log-mel vs WhisperFeatureExtractor(do_normalize=True) max abs diff 1.2e-07
(synthetic signals and real speech), mel filterbank diff 0.0. Model probability sensitivity
note: v3.2-cpu changed 0.597 -> 0.792 on one clip under those 1e-7 feature diffs (both
"done"); v3.1-cpu was bit-identical. The pinned v3.2 is the newer model (upstream benchmark
92.63% vs 90.13% overall accuracy, 31,527 samples) and the fixture pair separates by a wide
margin under both extractors, so the pin stands; T1/U1 should treat probabilities near 0.5
as soft evidence (they are not calibrated certainties).

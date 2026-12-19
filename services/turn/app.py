"""Smart Turn end-of-turn service (V0-4).

POST /v1/turn  raw 16 kHz mono PCM16 (any length up to the body cap; the last 8 s are used,
               zero-padded at the start when shorter — upstream truncate_audio_to_last_n_seconds)
               -> {"done": bool, "probability": float in 0..1}; done is probability > 0.5.
GET  /health   -> {"status": "ok"} once the model is loaded (the model loads before listen).

Model: Pipecat Smart Turn v3 CPU int8 ONNX, fetched at image build from a pinned Hugging Face
revision and sha256-verified (see Dockerfile / README.md). Never committed as a blob.

Inference mirrors upstream pipecat-ai/smart-turn inference.py at the pinned GitHub revision
(recorded in README.md): truncate/pad to 8 s, Whisper log-mel feature extraction
(chunk_length=8), one ONNX run. The feature extraction here is a numpy reimplementation
(no transformers/torch in the image); the service test compares its output shape/finiteness
on real clips and the pinned numbers are recorded in README.md.
"""

import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import onnxruntime as ort

SAMPLE_RATE = 16000
WINDOW_SAMPLES = 8 * SAMPLE_RATE            # model window: last 8 s
N_FFT = 400
HOP_LENGTH = 160
N_MELS = 80
MAX_BODY_BYTES = 1_048_576                  # internal service; legit calls are <= 256000 bytes
MODEL_PATH = os.environ.get("TURN_MODEL_PATH", "/app/model.onnx")

_predict_lock = threading.Lock()


def _mel_filterbank() -> np.ndarray:
    """Slaney mel filterbank (201 bins x 80 mels, float64), identical to transformers'
    WhisperFeatureExtractor.mel_filters for 16 kHz audio (verified: max diff 0.0)."""
    def hz_to_mel(f: np.ndarray) -> np.ndarray:
        # Slaney scale: linear (3/200 per Hz) below 1000 Hz, logarithmic above.
        return np.where(f >= 1000.0, 15.0 + np.log(np.maximum(f, 1e-12) / 1000.0) * (27.0 / np.log(6.4)), 3.0 * f / 200.0)

    def mel_to_hz(m: np.ndarray) -> np.ndarray:
        return np.where(m >= 15.0, 1000.0 * np.exp((np.log(6.4) / 27.0) * (m - 15.0)), 200.0 * m / 3.0)

    mel_freqs = np.linspace(float(hz_to_mel(np.array(0.0))), float(hz_to_mel(np.array(SAMPLE_RATE / 2))), N_MELS + 2)
    filter_freqs = mel_to_hz(mel_freqs)
    fft_freqs = np.linspace(0, SAMPLE_RATE // 2, 1 + N_FFT // 2)
    diff = np.diff(filter_freqs)
    slopes = np.expand_dims(filter_freqs, 0) - np.expand_dims(fft_freqs, 1)
    down = -slopes[:, :-2] / diff[:-1]
    up = slopes[:, 2:] / diff[1:]
    fb = np.maximum(0.0, np.minimum(down, up))
    enorm = 2.0 / (filter_freqs[2:N_MELS + 2] - filter_freqs[:N_MELS])
    fb *= np.expand_dims(enorm, 0)
    return fb


_MEL_FILTERS = _mel_filterbank()
_WINDOW = np.hanning(N_FFT + 1)[:-1]  # periodic Hann (hann_window default), float64


def log_mel_spectrogram(audio: np.ndarray) -> np.ndarray:
    """Whisper log-mel features for exactly 8 s of 16 kHz audio -> float32 array (80, 800).

    Mirrors transformers WhisperFeatureExtractor(do_normalize=True) on an already
    128000-sample waveform (verified vs transformers 5.27.1: max abs diff 1.2e-07):
    waveform zero-mean/unit-variance normalisation over the full window, centred
    reflect-padded STFT (801 frames, last dropped), log10 with ceiling at (max - 8),
    then (log + 4) / 4 scaling. Float64 spectrogram, float32 out.
    """
    x = ((audio - audio.mean()) / np.sqrt(audio.var() + 1e-7)).astype(np.float32, copy=False)
    xp = np.pad(x.astype(np.float64), N_FFT // 2, mode="reflect")
    n_frames = 1 + (len(xp) - N_FFT) // HOP_LENGTH  # 801 for 128000 samples
    idx = np.arange(N_FFT)[None, :] + HOP_LENGTH * np.arange(n_frames)[:, None]
    frames = xp[idx] * _WINDOW
    power = np.abs(np.fft.rfft(frames, n=N_FFT, axis=1)) ** 2  # (801 frames, 201 bins)
    mel = np.maximum(1e-10, power @ _MEL_FILTERS)  # (801, 80)
    log_spec = np.log10(mel).T[:, :-1]  # (80, 800): last frame dropped
    log_spec = np.maximum(log_spec, log_spec.max() - 8.0)
    log_spec = (log_spec + 4.0) / 4.0
    return log_spec.astype(np.float32)


def predict(pcm: bytes, session: ort.InferenceSession) -> tuple[bool, float]:
    if len(pcm) == 0:
        raise ValueError("empty audio")
    if len(pcm) % 2 != 0:
        raise ValueError("PCM16 audio has odd byte length")
    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    # Last 8 s at most, zero-padded at the beginning when shorter (upstream behaviour).
    if audio.shape[0] > WINDOW_SAMPLES:
        audio = audio[-WINDOW_SAMPLES:]
    elif audio.shape[0] < WINDOW_SAMPLES:
        audio = np.pad(audio, (WINDOW_SAMPLES - audio.shape[0], 0))
    features = np.expand_dims(log_mel_spectrogram(audio), axis=0)
    with _predict_lock:
        outputs = session.run(None, {"input_features": features})
    probability = float(np.asarray(outputs[0]).reshape(-1)[0])
    probability = min(1.0, max(0.0, probability))
    return probability > 0.5, probability


def build_session(model_path: str) -> ort.InferenceSession:
    opts = ort.SessionOptions()
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    opts.inter_op_num_threads = 1
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(model_path, sess_options=opts)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 10  # socket timeout (seconds): a stalled client cannot hold a thread forever
    session: ort.InferenceSession  # set in main before serving
    # Bounded inference concurrency: at most 4 calls compute at once, extra calls get a
    # fast 503 (the TS client answers "done" on any failure, so shedding load is safe).
    slots = threading.BoundedSemaphore(4)

    def log_message(self, fmt: str, *args) -> None:  # one short line per request, no audio data
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))
        sys.stderr.flush()

    def _json(self, status: int, obj: dict, close: bool = False) -> None:
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        if close:  # body unread / framing untrusted: do not reuse this keep-alive connection
            self.send_header("Connection", "close")
            self.close_connection = True
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path == "/health":
            self._json(200, {"status": "ok"})
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.path != "/v1/turn":
            self._json(404, {"error": "not found"}, close=True)
            return
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length) if raw_length is not None else -1
        except ValueError:
            length = -1
        if length < 0:
            self._json(400, {"error": "missing or invalid Content-Length"}, close=True)
            return
        if length > MAX_BODY_BYTES:
            self._json(413, {"error": "audio too large"}, close=True)
            return
        pcm = self.rfile.read(length) if length > 0 else b""
        if not self.slots.acquire(blocking=False):
            self._json(503, {"error": "busy"})
            return
        try:
            done, probability = predict(pcm, self.session)
        except ValueError as e:
            self._json(400, {"error": str(e)})
            return
        except Exception:
            import traceback
            traceback.print_exc()  # server log only; the client gets a generic 500
            self._json(500, {"error": "inference failed"})
            return
        finally:
            self.slots.release()
        self._json(200, {"done": done, "probability": probability})


def main() -> None:
    host = os.environ.get("TURN_HOST", "0.0.0.0")
    port = int(os.environ.get("TURN_PORT", "8000"))
    if not os.path.exists(MODEL_PATH):
        sys.stderr.write(f"model not found at {MODEL_PATH} (fetched at image build; see README.md)\n")
        sys.exit(1)
    Handler.session = build_session(MODEL_PATH)
    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    sys.stderr.write(f"smart-turn service listening on {host}:{port} model={MODEL_PATH}\n")
    sys.stderr.flush()
    server.serve_forever()


if __name__ == "__main__":
    main()
